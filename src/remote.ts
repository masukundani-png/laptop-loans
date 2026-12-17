import type { Db, Item, Loan, Movement, PurchaseOrder, Warehouse } from './types';

/** Reads and writes Supabase. The pure rules in inventory.ts decide what is allowed; the database enforces them again and owns the stock counts. */
export interface Profile {
  id: string;
  name: string;
}
export interface Query<T = unknown> extends PromiseLike<{ data: T | null; error: { message: string } | null }> {
  select(cols?: string): Query<T>;
  order(col: string, o?: { ascending: boolean }): Query<T>;
  limit(n: number): Query<T>;
  eq(col: string, v: string): Query<T>;
  insert(rows: object | object[]): Query<T>;
  update(row: object): Query<T>;
  delete(): Query<T>;
}
export interface Client {
  from(table: string): Query;
  rpc(fn: string): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

const pad = (n: number) => String(n).padStart(4, '0');

interface ItemRow { id: string; sku: string; name: string; category: string; warehouse: Warehouse; on_hand: number; reserved: number; reorder_point: number; unit_cost: number | string }
interface MoveRow { id: string; item_id: string; type: Movement['type']; qty: number; note: string; at: string; by_id: string | null }
interface OrderRow { id: string; number: number; item_id: string; qty: number; supplier: string; status: PurchaseOrder['status']; created_at: string; received_at: string | null }
interface LoanRow { id: string; item_id: string; borrower: string; reference: string; asset_tag: string; issued_on: string; due_on: string | null; returned_on: string | null }

export function fromRows(items: ItemRow[], moves: MoveRow[], orders: OrderRow[], loans: LoanRow[], profiles: Profile[]): Db {
  const who = (id: string | null) => profiles.find((p) => p.id === id)?.name ?? 'Unknown user';
  const name = (id: string) => items.find((i) => i.id === id)?.name ?? '';
  return {
    seq: 0,
    items: items.map((i): Item => ({ id: i.id, sku: i.sku, name: i.name, category: i.category, warehouse: i.warehouse, onHand: i.on_hand, reserved: i.reserved, reorderPoint: i.reorder_point, unitCost: Number(i.unit_cost) })),
    movements: moves.map((m): Movement => ({ id: m.id, itemId: m.item_id, itemName: name(m.item_id), type: m.type, qty: m.qty, note: m.note, at: m.at, by: who(m.by_id) })),
    orders: orders.map((o): PurchaseOrder => ({ id: o.id, number: `PO-${pad(o.number)}`, itemId: o.item_id, qty: o.qty, supplier: o.supplier, status: o.status, createdAt: o.created_at, receivedAt: o.received_at ?? undefined })),
    loans: loans.map((l): Loan => ({ id: l.id, itemId: l.item_id, itemName: name(l.item_id), borrower: l.borrower, reference: l.reference, assetTag: l.asset_tag, issuedOn: l.issued_on, dueOn: l.due_on ?? '', returnedOn: l.returned_on ?? undefined })),
  };
}

const fail = (e: { message: string } | null) => {
  if (e) throw new Error(e.message);
};

export async function fetchAll(c: Client): Promise<{ db: Db; staff: Profile[] }> {
  // Add anything received in KME Procurement to stock first. A failure here (for example Procurement not set up yet) must not block loading.
  try {
    await c.rpc('inv_apply_procurement');
  } catch {
    /* ignore */
  }
  const get = async <T,>(q: Query): Promise<T> => {
    const { data, error } = await q;
    fail(error);
    return (data ?? []) as T;
  };
  const [i, m, o, l, p] = await Promise.all([
    get<ItemRow[]>(c.from('inv_items').select('*').order('created_at', { ascending: true })),
    get<MoveRow[]>(c.from('inv_movements').select('*').order('at', { ascending: false }).limit(500)),
    get<OrderRow[]>(c.from('inv_orders').select('*').order('created_at', { ascending: false })),
    get<LoanRow[]>(c.from('inv_loans').select('*').order('issued_on', { ascending: false })),
    get<Profile[]>(c.from('profiles').select('id,name')),
  ]);
  return { db: fromRows(i, m, o, l, p), staff: p };
}

/**
 * Works out what changed between two copies of the data and sends only that. Stock counts are never sent:
 * the database changes them when it records a movement, a loan or a received order.
 */
export async function persist(c: Client, prev: Db, next: Db): Promise<void> {
  const send = async (q: Query) => {
    const { error } = await q;
    fail(error);
  };
  const oldItems = new Map(prev.items.map((i) => [i.id, i]));
  const keptItems = new Set(next.items.map((i) => i.id));
  for (const i of prev.items) if (!keptItems.has(i.id)) await send(c.from('inv_items').delete().eq('id', i.id));
  for (const i of next.items) {
    const row = { sku: i.sku, name: i.name, category: i.category, warehouse: i.warehouse, reorder_point: i.reorderPoint, unit_cost: i.unitCost };
    const o = oldItems.get(i.id);
    if (!o) await send(c.from('inv_items').insert({ id: i.id, ...row }));
    else if (JSON.stringify([o.sku, o.name, o.category, o.warehouse, o.reorderPoint, o.unitCost]) !== JSON.stringify([i.sku, i.name, i.category, i.warehouse, i.reorderPoint, i.unitCost])) {
      await send(c.from('inv_items').update(row).eq('id', i.id));
    }
  }

  // Orders first, so the stock movement that receiving an order creates is made by the server, not sent twice.
  const oldOrders = new Map(prev.orders.map((o) => [o.id, o]));
  const receivedNotes = new Set<string>();
  for (const o of [...next.orders].reverse()) {
    const old = oldOrders.get(o.id);
    if (!old) await send(c.from('inv_orders').insert({ id: o.id, item_id: o.itemId, qty: o.qty, supplier: o.supplier }));
    else if (old.status === 'Open' && (o.status === 'Received' || o.status === 'Cancelled')) {
      if (o.status === 'Received') receivedNotes.add(`${o.itemId}|Received ${o.number} from ${o.supplier}`);
      await send(c.from('inv_orders').update({ status: o.status }).eq('id', o.id));
    }
  }

  // Loans and returns also create their own movement on the server.
  const oldLoans = new Map(prev.loans.map((l) => [l.id, l]));
  for (const l of [...next.loans].reverse()) {
    const old = oldLoans.get(l.id);
    if (!old) await send(c.from('inv_loans').insert({ id: l.id, item_id: l.itemId, borrower: l.borrower, reference: l.reference, asset_tag: l.assetTag, issued_on: l.issuedOn, due_on: l.dueOn || null }));
    else if (!old.returnedOn && l.returnedOn) await send(c.from('inv_loans').update({ returned_on: l.returnedOn }).eq('id', l.id));
  }

  const oldMoves = new Set(prev.movements.map((m) => m.id));
  for (const m of [...next.movements].reverse()) {
    if (oldMoves.has(m.id) || m.type === 'loan' || m.type === 'return') continue;
    if (m.type === 'receive' && receivedNotes.has(`${m.itemId}|${m.note}`)) continue;
    await send(c.from('inv_movements').insert({ id: m.id, item_id: m.itemId, type: m.type, qty: m.qty, note: m.note }));
  }
}
