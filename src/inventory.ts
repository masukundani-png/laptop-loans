import { makeId } from './ids';
import type { Db, Item, Loan, Movement, MovementType, PurchaseOrder, StockStatus } from './types';

/** Pure stock rules. Every function returns a new Db or an error message; nothing here touches storage. */
export type Result = { ok: true; db: Db } | { ok: false; error: string };

const fail = (error: string): Result => ({ ok: false, error });
const isCount = (n: number) => Number.isInteger(n) && n >= 0;
const isPositive = (n: number) => Number.isInteger(n) && n > 0;

export const available = (i: Item) => i.onHand - i.reserved;

export function statusOf(i: Item): StockStatus {
  if (available(i) <= 0) return 'out';
  if (i.onHand <= i.reorderPoint) return 'low';
  return 'ok';
}

export const incomingUnits = (db: Db, itemId: string) =>
  db.orders.filter((o) => o.itemId === itemId && o.status === 'Open').reduce((n, o) => n + o.qty, 0);

export function totals(db: Db) {
  const valuation = db.items.reduce((s, i) => s + i.onHand * i.unitCost, 0);
  const low = db.items.filter((i) => statusOf(i) === 'low').length;
  const out = db.items.filter((i) => statusOf(i) === 'out').length;
  const openOrders = db.orders.filter((o) => o.status === 'Open').length;
  const onLoan = db.items.reduce((n, i) => n + i.reserved, 0);
  return { valuation, low, out, openOrders, onLoan, lines: db.items.length };
}

/** Items at or below their reorder point that have no open order covering the shortfall. */
export function needsReorder(db: Db): Item[] {
  return db.items.filter((i) => {
    const s = statusOf(i);
    return s !== 'ok' && i.onHand + incomingUnits(db, i.id) <= i.reorderPoint;
  });
}

const nowIso = () => new Date().toISOString();

function addMovement(db: Db, item: Item, type: MovementType, qty: number, note: string, by: string): Db {
  const m: Movement = { id: makeId('M', db.seq + 1), itemId: item.id, itemName: item.name, type, qty, note, at: nowIso(), by };
  return { ...db, seq: db.seq + 1, movements: [m, ...db.movements].slice(0, 500) };
}

const replaceItem = (db: Db, item: Item): Db => ({ ...db, items: db.items.map((i) => (i.id === item.id ? item : i)) });
const find = (db: Db, id: string) => db.items.find((i) => i.id === id);

export type ItemInput = Omit<Item, 'id' | 'reserved'>;

export function validateItem(db: Db, input: ItemInput, editingId?: string): string | null {
  if (!input.sku.trim()) return 'SKU is required.';
  if (!input.name.trim()) return 'Name is required.';
  if (db.items.some((i) => i.id !== editingId && i.sku.toLowerCase() === input.sku.trim().toLowerCase()))
    return 'That SKU already exists.';
  if (!isCount(input.onHand)) return 'On hand must be a whole number, zero or more.';
  if (!isCount(input.reorderPoint)) return 'Reorder point must be a whole number, zero or more.';
  if (!(Number.isFinite(input.unitCost) && input.unitCost >= 0)) return 'Unit cost must be zero or more.';
  return null;
}

export function addItem(db: Db, input: ItemInput, by: string): Result {
  const err = validateItem(db, input);
  if (err) return fail(err);
  const id = makeId('ITM', db.seq + 1);
  const item: Item = { ...input, sku: input.sku.trim(), name: input.name.trim(), category: input.category.trim() || 'General', id, reserved: 0 };
  let next: Db = { ...db, seq: db.seq + 1, items: [...db.items, item] };
  if (item.onHand > 0) next = addMovement(next, item, 'receive', item.onHand, 'Opening stock', by);
  return { ok: true, db: next };
}

export function updateItem(db: Db, id: string, input: ItemInput): Result {
  const cur = find(db, id);
  if (!cur) return fail('Item not found.');
  const err = validateItem(db, input, id);
  if (err) return fail(err);
  // On-hand changes go through Adjust so they are logged; here only descriptive fields change.
  return {
    ok: true,
    db: replaceItem(db, { ...cur, sku: input.sku.trim(), name: input.name.trim(), category: input.category.trim() || 'General', warehouse: input.warehouse, reorderPoint: input.reorderPoint, unitCost: input.unitCost }),
  };
}

export function deleteItem(db: Db, id: string): Result {
  const cur = find(db, id);
  if (!cur) return fail('Item not found.');
  if (cur.reserved > 0) return fail('Return the open loans for this item before deleting it.');
  if (db.orders.some((o) => o.itemId === id && o.status === 'Open')) return fail('Cancel or receive the open purchase orders first.');
  return { ok: true, db: { ...db, items: db.items.filter((i) => i.id !== id) } };
}

export function receiveStock(db: Db, id: string, qty: number, note: string, by: string): Result {
  const cur = find(db, id);
  if (!cur) return fail('Item not found.');
  if (!isPositive(qty)) return fail('Quantity must be a whole number above zero.');
  return { ok: true, db: addMovement(replaceItem(db, { ...cur, onHand: cur.onHand + qty }), cur, 'receive', qty, note, by) };
}

export function issueStock(db: Db, id: string, qty: number, note: string, by: string): Result {
  const cur = find(db, id);
  if (!cur) return fail('Item not found.');
  if (!isPositive(qty)) return fail('Quantity must be a whole number above zero.');
  if (qty > available(cur)) return fail(`Only ${available(cur)} available (${cur.reserved} out on loan).`);
  return { ok: true, db: addMovement(replaceItem(db, { ...cur, onHand: cur.onHand - qty }), cur, 'issue', -qty, note, by) };
}

/** Sets on-hand to a counted quantity (stock take). Cannot go below units out on loan. */
export function adjustStock(db: Db, id: string, counted: number, note: string, by: string): Result {
  const cur = find(db, id);
  if (!cur) return fail('Item not found.');
  if (!isCount(counted)) return fail('Counted quantity must be a whole number, zero or more.');
  if (counted < cur.reserved) return fail(`${cur.reserved} unit(s) are out on loan, so the count cannot be lower.`);
  const delta = counted - cur.onHand;
  if (delta === 0) return fail('The count matches what is already recorded.');
  return { ok: true, db: addMovement(replaceItem(db, { ...cur, onHand: counted }), cur, 'adjust', delta, note || 'Stock take', by) };
}

export function createOrder(db: Db, itemId: string, qty: number, supplier: string): Result {
  const cur = find(db, itemId);
  if (!cur) return fail('Item not found.');
  if (!isPositive(qty)) return fail('Quantity must be a whole number above zero.');
  if (!supplier.trim()) return fail('Supplier is required.');
  const seq = db.seq + 1;
  const po: PurchaseOrder = { id: makeId('PO', seq), number: `PO-${String(seq).padStart(4, '0')}`, itemId, qty, supplier: supplier.trim(), status: 'Open', createdAt: nowIso() };
  return { ok: true, db: { ...db, seq, orders: [po, ...db.orders] } };
}

export function receiveOrder(db: Db, orderId: string, by: string): Result {
  const po = db.orders.find((o) => o.id === orderId);
  if (!po) return fail('Order not found.');
  if (po.status !== 'Open') return fail('Only open orders can be received.');
  const r = receiveStock(db, po.itemId, po.qty, `Received ${po.number} from ${po.supplier}`, by);
  if (!r.ok) return r;
  return { ok: true, db: { ...r.db, orders: r.db.orders.map((o) => (o.id === orderId ? { ...o, status: 'Received', receivedAt: nowIso() } : o)) } };
}

export function cancelOrder(db: Db, orderId: string): Result {
  const po = db.orders.find((o) => o.id === orderId);
  if (!po) return fail('Order not found.');
  if (po.status !== 'Open') return fail('Only open orders can be cancelled.');
  return { ok: true, db: { ...db, orders: db.orders.map((o) => (o.id === orderId ? { ...o, status: 'Cancelled' } : o)) } };
}

export interface LoanInput {
  itemId: string;
  borrower: string;
  reference: string;
  assetTag: string;
  issuedOn: string;
  dueOn: string;
}

export function issueLoan(db: Db, input: LoanInput, by: string): Result {
  const cur = find(db, input.itemId);
  if (!cur) return fail('Item not found.');
  if (!input.borrower.trim()) return fail('Borrower name is required.');
  if (!input.issuedOn) return fail('Issue date is required.');
  if (input.dueOn && input.dueOn < input.issuedOn) return fail('The due date cannot be before the issue date.');
  if (available(cur) < 1) return fail('None available to lend: every unit is already out on loan.');
  const tag = input.assetTag.trim();
  if (tag && db.loans.some((l) => !l.returnedOn && l.assetTag.toLowerCase() === tag.toLowerCase()))
    return fail('That asset tag is already out on loan.');
  const seq = db.seq + 1;
  const loan: Loan = { id: makeId('LN', seq), itemId: cur.id, itemName: cur.name, borrower: input.borrower.trim(), reference: input.reference.trim(), assetTag: tag, issuedOn: input.issuedOn, dueOn: input.dueOn };
  let next: Db = { ...db, seq, loans: [loan, ...db.loans] };
  next = replaceItem(next, { ...cur, reserved: cur.reserved + 1 });
  next = addMovement(next, cur, 'loan', 0, `Loaned to ${loan.borrower}${tag ? ` (${tag})` : ''}`, by);
  return { ok: true, db: next };
}

export function returnLoan(db: Db, loanId: string, on: string, by: string): Result {
  const loan = db.loans.find((l) => l.id === loanId);
  if (!loan) return fail('Loan not found.');
  if (loan.returnedOn) return fail('This loan is already returned.');
  const cur = find(db, loan.itemId);
  let next: Db = { ...db, loans: db.loans.map((l) => (l.id === loanId ? { ...l, returnedOn: on } : l)) };
  if (cur) {
    next = replaceItem(next, { ...cur, reserved: Math.max(0, cur.reserved - 1) });
    next = addMovement(next, cur, 'return', 0, `Returned by ${loan.borrower}${loan.assetTag ? ` (${loan.assetTag})` : ''}`, by);
  }
  return { ok: true, db: next };
}

export const isOverdue = (l: Loan, today: string) => !l.returnedOn && !!l.dueOn && l.dueOn < today;

export function toCsv(db: Db): string {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const rows = [['SKU', 'Name', 'Category', 'Warehouse', 'On hand', 'On loan', 'Available', 'Reorder point', 'Unit cost', 'Status']];
  for (const i of db.items) rows.push([i.sku, i.name, i.category, i.warehouse, i.onHand, i.reserved, available(i), i.reorderPoint, i.unitCost, statusOf(i)].map(String));
  return rows.map((r) => r.map(esc).join(',')).join('\n');
}

export interface IncomingReceipt {
  id: string;
  orderNumber: string;
  sku: string;
  qty: number;
}

/**
 * Adds goods received in KME Procurement to stock. Each receipt is applied once (tracked by id),
 * receipts for unknown SKUs are left for later, so adding the item afterwards picks them up.
 */
export function applyReceipts(db: Db, receipts: IncomingReceipt[], by = 'KME Procurement'): Db {
  let next = db;
  const done = new Set(db.appliedReceipts ?? []);
  for (const r of receipts) {
    if (done.has(r.id)) continue;
    const item = next.items.find((x) => x.sku.toLowerCase() === r.sku.toLowerCase());
    if (!item || !isPositive(r.qty)) continue;
    const res = receiveStock(next, item.id, r.qty, `Received ${r.orderNumber} (Procurement)`, by);
    if (!res.ok) continue;
    done.add(r.id);
    next = { ...res.db, appliedReceipts: [...done] };
  }
  return next;
}
