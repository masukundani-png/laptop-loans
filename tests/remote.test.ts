import { describe, expect, it } from 'vitest';
import { addItem, adjustStock, cancelOrder, createOrder, issueLoan, issueStock, receiveOrder, returnLoan, updateItem, type Result } from '../src/inventory';
import { fetchAll, fromRows, persist, type Client, type Query } from '../src/remote';
import { emptyDb } from '../src/seed';
import type { Db } from '../src/types';

type Call = { table: string; op: string; arg?: Record<string, unknown>; eq?: string };
function fake(calls: Call[], failure?: string): Client {
  return {
    from(table: string) {
      let call: Call = { table, op: 'select' };
      const q = {} as Record<string, unknown>;
      const self = q as unknown as Query;
      q.insert = (arg: Record<string, unknown>) => ((call = { table, op: 'insert', arg }), self);
      q.update = (arg: Record<string, unknown>) => ((call = { table, op: 'update', arg }), self);
      q.delete = () => ((call = { table, op: 'delete' }), self);
      q.select = () => self;
      q.order = () => self;
      q.limit = () => self;
      q.eq = (_c: string, v: string) => ((call.eq = v), self);
      q.then = (res: (v: unknown) => unknown) => {
        if (call.op !== 'select') calls.push(call);
        return Promise.resolve(res({ data: call.op === 'select' ? [] : null, error: failure && call.op !== 'select' ? { message: failure } : null }));
      };
      return self;
    },
    rpc: (fn: string) => {
      calls.push({ table: 'rpc', op: fn });
      return Promise.resolve({ data: 0, error: null });
    },
  };
}
const ok = (r: Result): Db => {
  if (!r.ok) throw new Error(r.error);
  return r.db;
};
const base = { sku: 'LT-1', name: 'Laptop', category: 'Laptops', warehouse: 'Central Vault' as const, onHand: 5, reorderPoint: 2, unitCost: 100 };
const names = (calls: Call[]) => calls.map((c) => `${c.table}:${c.op}`);

describe('inventory remote persist', () => {
  it('sends a new item without stock counts, then the opening-stock movement', async () => {
    const b = ok(addItem(emptyDb(), base, 'T'));
    const calls: Call[] = [];
    await persist(fake(calls), emptyDb(), b);
    expect(names(calls)).toEqual(['inv_items:insert', 'inv_movements:insert']);
    expect(calls[0].arg).not.toHaveProperty('on_hand');
    expect(calls[0].arg).not.toHaveProperty('reserved');
    expect(calls[1].arg).toMatchObject({ type: 'receive', qty: 5, note: 'Opening stock' });
  });

  it('sends issue and adjust movements as signed changes, and edits as item updates', async () => {
    const a = ok(addItem(emptyDb(), base, 'T'));
    const id = a.items[0].id;
    const b = ok(issueStock(a, id, 2, 'sold', 'T'));
    let calls: Call[] = [];
    await persist(fake(calls), a, b);
    expect(calls[0].arg).toMatchObject({ type: 'issue', qty: -2 });
    const c = ok(adjustStock(b, id, 10, '', 'T'));
    calls = [];
    await persist(fake(calls), b, c);
    expect(calls[0].arg).toMatchObject({ type: 'adjust', qty: 7 });
    const d = ok(updateItem(c, id, { ...base, onHand: 999, name: 'Laptop 14' }));
    calls = [];
    await persist(fake(calls), c, d);
    expect(names(calls)).toEqual(['inv_items:update']);
    expect(calls[0].arg).not.toHaveProperty('on_hand');
  });

  it('lets the server record the movement for loans, returns and received orders', async () => {
    const a = ok(addItem(emptyDb(), base, 'T'));
    const id = a.items[0].id;
    const b = ok(issueLoan(a, { itemId: id, borrower: 'Zanele', reference: '', assetTag: 'T1', issuedOn: '2026-03-01', dueOn: '2026-03-10' }, 'T'));
    let calls: Call[] = [];
    await persist(fake(calls), a, b);
    expect(names(calls)).toEqual(['inv_loans:insert']);
    const c = ok(returnLoan(b, b.loans[0].id, '2026-03-04', 'T'));
    calls = [];
    await persist(fake(calls), b, c);
    expect(names(calls)).toEqual(['inv_loans:update']);
    expect(calls[0].arg).toEqual({ returned_on: '2026-03-04' });

    const o1 = ok(createOrder(c, id, 4, 'Dell'));
    calls = [];
    await persist(fake(calls), c, o1);
    expect(names(calls)).toEqual(['inv_orders:insert']);
    const o2 = ok(receiveOrder(o1, o1.orders[0].id, 'T'));
    calls = [];
    await persist(fake(calls), o1, o2);
    expect(names(calls)).toEqual(['inv_orders:update']); // the receive movement is made by the server
    expect(calls[0].arg).toEqual({ status: 'Received' });
    const o3 = ok(cancelOrder(o1, o1.orders[0].id));
    calls = [];
    await persist(fake(calls), o1, o3);
    expect(calls[0].arg).toEqual({ status: 'Cancelled' });
  });

  it('surfaces the database message', async () => {
    const b = ok(addItem(emptyDb(), base, 'T'));
    await expect(persist(fake([], 'That SKU already exists.'), emptyDb(), b)).rejects.toThrow('already exists');
  });
});

describe('fetchAll and fromRows', () => {
  it('asks the server to apply Procurement receipts before reading', async () => {
    const calls: Call[] = [];
    await fetchAll(fake(calls));
    expect(calls[0]).toEqual({ table: 'rpc', op: 'inv_apply_procurement' });
  });
  it('maps rows to the app model', () => {
    const db = fromRows(
      [{ id: 'i', sku: 'LT-1', name: 'Laptop', category: 'L', warehouse: 'North Hub', on_hand: 5, reserved: 1, reorder_point: 2, unit_cost: '100.00' }],
      [{ id: 'm', item_id: 'i', type: 'loan', qty: 0, note: 'Loaned', at: 'a', by_id: 'u' }],
      [{ id: 'o', number: 4, item_id: 'i', qty: 3, supplier: 'Dell', status: 'Open', created_at: 'a', received_at: null }],
      [{ id: 'l', item_id: 'i', borrower: 'Z', reference: '', asset_tag: 'T1', issued_on: '2026-03-01', due_on: null, returned_on: null }],
      [{ id: 'u', name: 'Naledi' }],
    );
    expect(db.items[0]).toMatchObject({ onHand: 5, reserved: 1, unitCost: 100 });
    expect(db.movements[0]).toMatchObject({ itemName: 'Laptop', by: 'Naledi' });
    expect(db.orders[0].number).toBe('PO-0004');
    expect(db.loans[0]).toMatchObject({ itemName: 'Laptop', dueOn: '' });
  });
});
