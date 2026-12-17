import { describe, expect, it } from 'vitest';
import {
  addItem, adjustStock, applyReceipts, available, cancelOrder, createOrder, deleteItem, incomingUnits, isOverdue, issueLoan,
  issueStock, needsReorder, receiveOrder, receiveStock, returnLoan, statusOf, toCsv, totals, updateItem, type Result,
} from '../src/inventory';
import { emptyDb, sampleDb } from '../src/seed';
import type { Db } from '../src/types';

const ok = (r: Result): Db => {
  if (!r.ok) throw new Error(r.error);
  return r.db;
};
const base = { sku: 'LT-1', name: 'Laptop', category: 'Laptops', warehouse: 'Central Vault' as const, onHand: 5, reorderPoint: 2, unitCost: 100 };
const withItem = () => ok(addItem(emptyDb(), base, 'T'));

describe('items', () => {
  it('adds an item and logs opening stock', () => {
    const db = withItem();
    expect(db.items).toHaveLength(1);
    expect(db.movements[0]).toMatchObject({ type: 'receive', qty: 5 });
  });
  it('rejects a duplicate SKU, ignoring case', () => {
    const r = addItem(withItem(), { ...base, sku: 'lt-1' }, 'T');
    expect(r).toMatchObject({ ok: false, error: 'That SKU already exists.' });
  });
  it('rejects negative and fractional numbers', () => {
    expect(addItem(emptyDb(), { ...base, onHand: -1 }, 'T').ok).toBe(false);
    expect(addItem(emptyDb(), { ...base, reorderPoint: 1.5 }, 'T').ok).toBe(false);
    expect(addItem(emptyDb(), { ...base, unitCost: -5 }, 'T').ok).toBe(false);
  });
  it('edits descriptive fields without changing on-hand', () => {
    const db = withItem();
    const next = ok(updateItem(db, db.items[0].id, { ...base, onHand: 99, name: 'Laptop 14' }));
    expect(next.items[0]).toMatchObject({ name: 'Laptop 14', onHand: 5 });
  });
  it('refuses to delete an item that is out on loan', () => {
    let db = withItem();
    db = ok(issueLoan(db, { itemId: db.items[0].id, borrower: 'A', reference: '', assetTag: '', issuedOn: '2026-01-01', dueOn: '' }, 'T'));
    expect(deleteItem(db, db.items[0].id)).toMatchObject({ ok: false });
  });
});

describe('stock movements', () => {
  it('receives and issues stock', () => {
    let db = withItem();
    const id = db.items[0].id;
    db = ok(receiveStock(db, id, 3, '', 'T'));
    db = ok(issueStock(db, id, 4, '', 'T'));
    expect(db.items[0].onHand).toBe(4);
  });
  it('cannot issue more than is available', () => {
    let db = withItem();
    const id = db.items[0].id;
    db = ok(issueLoan(db, { itemId: id, borrower: 'A', reference: '', assetTag: '', issuedOn: '2026-01-01', dueOn: '' }, 'T'));
    expect(issueStock(db, id, 5, '', 'T')).toMatchObject({ ok: false });
    expect(ok(issueStock(db, id, 4, '', 'T')).items[0].onHand).toBe(1);
  });
  it('rejects zero or fractional quantities', () => {
    const db = withItem();
    expect(receiveStock(db, db.items[0].id, 0, '', 'T').ok).toBe(false);
    expect(issueStock(db, db.items[0].id, 1.5, '', 'T').ok).toBe(false);
  });
  it('adjusts to a counted quantity and logs the difference', () => {
    const db = ok(adjustStock(withItem(), withItem().items[0].id, 3, '', 'T'));
    expect(db.items[0].onHand).toBe(3);
    expect(db.movements[0]).toMatchObject({ type: 'adjust', qty: -2 });
  });
  it('will not count below units out on loan, or accept an unchanged count', () => {
    let db = withItem();
    const id = db.items[0].id;
    db = ok(issueLoan(db, { itemId: id, borrower: 'A', reference: '', assetTag: '', issuedOn: '2026-01-01', dueOn: '' }, 'T'));
    expect(adjustStock(db, id, 0, '', 'T').ok).toBe(false);
    expect(adjustStock(db, id, 5, '', 'T').ok).toBe(false);
  });
});

describe('status and reorder', () => {
  it('classifies ok, low and out', () => {
    const db = withItem();
    const i = db.items[0];
    expect(statusOf(i)).toBe('ok');
    expect(statusOf({ ...i, onHand: 2 })).toBe('low');
    expect(statusOf({ ...i, onHand: 0 })).toBe('out');
    expect(statusOf({ ...i, onHand: 3, reserved: 3 })).toBe('out');
  });
  it('flags items to reorder until an open order covers them', () => {
    let db = ok(adjustStock(withItem(), withItem().items[0].id, 1, '', 'T'));
    expect(needsReorder(db)).toHaveLength(1);
    db = ok(createOrder(db, db.items[0].id, 10, 'Supplier'));
    expect(incomingUnits(db, db.items[0].id)).toBe(10);
    expect(needsReorder(db)).toHaveLength(0);
  });
});

describe('purchase orders', () => {
  it('receiving an order adds stock once', () => {
    let db = withItem();
    db = ok(createOrder(db, db.items[0].id, 6, 'Supplier'));
    const poId = db.orders[0].id;
    db = ok(receiveOrder(db, poId, 'T'));
    expect(db.items[0].onHand).toBe(11);
    expect(db.orders[0].status).toBe('Received');
    expect(receiveOrder(db, poId, 'T').ok).toBe(false);
  });
  it('cancelled orders add nothing and are no longer incoming', () => {
    let db = withItem();
    db = ok(createOrder(db, db.items[0].id, 6, 'Supplier'));
    db = ok(cancelOrder(db, db.orders[0].id));
    expect(incomingUnits(db, db.items[0].id)).toBe(0);
    expect(receiveOrder(db, db.orders[0].id, 'T').ok).toBe(false);
  });
  it('needs a supplier and a positive quantity', () => {
    const db = withItem();
    expect(createOrder(db, db.items[0].id, 5, ' ').ok).toBe(false);
    expect(createOrder(db, db.items[0].id, 0, 'S').ok).toBe(false);
  });
});

describe('loans', () => {
  const loan = (db: Db, extra = {}) => ({ itemId: db.items[0].id, borrower: 'Thabo', reference: 'E1', assetTag: 'LT-0101', issuedOn: '2026-01-01', dueOn: '2026-02-01', ...extra });
  it('issuing a loan holds a unit back and returning releases it', () => {
    let db = withItem();
    db = ok(issueLoan(db, loan(db), 'T'));
    expect(db.items[0].reserved).toBe(1);
    expect(available(db.items[0])).toBe(4);
    db = ok(returnLoan(db, db.loans[0].id, '2026-01-10', 'T'));
    expect(db.items[0].reserved).toBe(0);
    expect(returnLoan(db, db.loans[0].id, '2026-01-11', 'T').ok).toBe(false);
  });
  it('does not lend an asset tag twice, but allows it again after return', () => {
    let db = withItem();
    db = ok(issueLoan(db, loan(db), 'T'));
    expect(issueLoan(db, loan(db, { borrower: 'Other' }), 'T').ok).toBe(false);
    db = ok(returnLoan(db, db.loans[0].id, '2026-01-10', 'T'));
    expect(issueLoan(db, loan(db, { borrower: 'Other' }), 'T').ok).toBe(true);
  });
  it('stops when every unit is already out', () => {
    let db = ok(addItem(emptyDb(), { ...base, onHand: 1 }, 'T'));
    db = ok(issueLoan(db, loan(db, { assetTag: 'A' }), 'T'));
    expect(issueLoan(db, loan(db, { assetTag: 'B' }), 'T').ok).toBe(false);
  });
  it('validates dates and borrower', () => {
    const db = withItem();
    expect(issueLoan(db, loan(db, { dueOn: '2025-12-01' }), 'T').ok).toBe(false);
    expect(issueLoan(db, loan(db, { borrower: ' ' }), 'T').ok).toBe(false);
  });
  it('detects overdue loans only while open', () => {
    let db = withItem();
    db = ok(issueLoan(db, loan(db), 'T'));
    expect(isOverdue(db.loans[0], '2026-03-01')).toBe(true);
    expect(isOverdue(db.loans[0], '2026-01-15')).toBe(false);
    db = ok(returnLoan(db, db.loans[0].id, '2026-02-02', 'T'));
    expect(isOverdue(db.loans[0], '2026-03-01')).toBe(false);
  });
});

describe('totals and export', () => {
  it('computes valuation and counts', () => {
    const db = ok(addItem(withItem(), { ...base, sku: 'B', name: 'B', onHand: 0, unitCost: 10 }, 'T'));
    expect(totals(db)).toMatchObject({ valuation: 500, out: 1, lines: 2 });
  });
  it('exports a quoted CSV with a header', () => {
    const csv = toCsv(withItem());
    expect(csv.split('\n')[0]).toContain('"SKU"');
    expect(csv).toContain('"Laptop"');
  });
  it('sample data is internally consistent', () => {
    const db = sampleDb('T');
    expect(db.items.length).toBeGreaterThan(5);
    expect(db.loans.filter((l) => !l.returnedOn).length).toBe(totals(db).onLoan);
    expect(needsReorder(db).length).toBeGreaterThan(0);
  });
});

describe('procurement receipts', () => {
  const stocked = () => ({ ...withItem() });
  it('adds received goods to stock once', () => {
    const rc = [{ id: 'RCT-1', orderNumber: 'PO-0001', sku: base.sku.toLowerCase(), qty: 5 }];
    const once = applyReceipts(stocked(), rc);
    expect(once.items[0].onHand).toBe(10);
    const twice = applyReceipts(once, rc);
    expect(twice.items[0].onHand).toBe(10);
    expect(twice.movements[0].note).toContain('PO-0001');
  });
  it('waits for an unknown SKU', () => {
    const db = stocked();
    const out = applyReceipts(db, [{ id: 'RCT-2', orderNumber: 'PO-2', sku: 'NOPE', qty: 3 }]);
    expect(out).toBe(db);
  });
});
