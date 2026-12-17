import { useState, type FormEvent } from 'react';
import { WAREHOUSES, type Item, type Warehouse } from '../types';
import { available, type ItemInput } from '../inventory';
import { run } from '../store';
import { addItem, adjustStock, createOrder, deleteItem, issueLoan, issueStock, receiveStock, updateItem } from '../inventory';
import { ErrorLine, Field, inputCls, Modal, primaryBtn, ghostBtn } from './ui';

const num = (s: string) => (s.trim() === '' ? NaN : Number(s));
const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

function Actions({ onClose, label }: { onClose: () => void; label: string }) {
  return (
    <div className="mt-5 flex justify-end gap-2">
      <button type="button" onClick={onClose} className={ghostBtn}>
        Cancel
      </button>
      <button type="submit" className={primaryBtn}>
        {label}
      </button>
    </div>
  );
}

export function ItemModal({ item, onClose }: { item?: Item; onClose: () => void }) {
  const [f, setF] = useState({
    sku: item?.sku ?? '', name: item?.name ?? '', category: item?.category ?? '', warehouse: (item?.warehouse ?? WAREHOUSES[0]) as Warehouse,
    onHand: String(item?.onHand ?? 0), reorderPoint: String(item?.reorderPoint ?? 0), unitCost: String(item?.unitCost ?? 0),
  });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const input: ItemInput = { sku: f.sku, name: f.name, category: f.category, warehouse: f.warehouse, onHand: num(f.onHand), reorderPoint: num(f.reorderPoint), unitCost: num(f.unitCost) };
    const err = run((db, by) => (item ? updateItem(db, item.id, input) : addItem(db, input, by)));
    if (err) setError(err);
    else onClose();
  };
  return (
    <Modal title={item ? 'Edit item' : 'Add item'} onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-3">
        <Field label="SKU">{(id) => <input id={id} className={inputCls} value={f.sku} onChange={set('sku')} />}</Field>
        <Field label="Name">{(id) => <input id={id} className={inputCls} value={f.name} onChange={set('name')} />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category">{(id) => <input id={id} className={inputCls} value={f.category} onChange={set('category')} placeholder="General" />}</Field>
          <Field label="Warehouse">
            {(id) => (
              <select id={id} className={inputCls} value={f.warehouse} onChange={set('warehouse')}>
                {WAREHOUSES.map((w) => <option key={w}>{w}</option>)}
              </select>
            )}
          </Field>
        </div>
        <div className="grid grid-cols-3 gap-3">
          {!item && <Field label="On hand">{(id) => <input id={id} inputMode="numeric" className={inputCls} value={f.onHand} onChange={set('onHand')} />}</Field>}
          <Field label="Reorder at">{(id) => <input id={id} inputMode="numeric" className={inputCls} value={f.reorderPoint} onChange={set('reorderPoint')} />}</Field>
          <Field label="Unit cost (R)">{(id) => <input id={id} inputMode="decimal" className={inputCls} value={f.unitCost} onChange={set('unitCost')} />}</Field>
        </div>
        {item && <p className="text-xs text-slate-500">To change the quantity on hand, use Receive, Issue or Count so the change is logged.</p>}
        <ErrorLine error={error} />
        {item && (
          <button
            type="button"
            onClick={() => {
              if (!window.confirm(`Delete ${item.name}? Its movement history stays in the log.`)) return;
              const err = run((db) => deleteItem(db, item.id));
              if (err) setError(err);
              else onClose();
            }}
            className="mt-3 text-xs text-rose-300 underline cursor-pointer"
          >
            Delete this item
          </button>
        )}
        <Actions onClose={onClose} label={item ? 'Save' : 'Add item'} />
      </form>
    </Modal>
  );
}

export type MoveKind = 'receive' | 'issue' | 'count';
export function MoveModal({ item, kind, onClose }: { item: Item; kind: MoveKind; onClose: () => void }) {
  const [qty, setQty] = useState(kind === 'count' ? String(item.onHand) : '1');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const titles = { receive: 'Receive stock', issue: 'Issue stock', count: 'Stock count' };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = num(qty);
    const err = run((db, by) =>
      kind === 'receive' ? receiveStock(db, item.id, n, note, by) : kind === 'issue' ? issueStock(db, item.id, n, note, by) : adjustStock(db, item.id, n, note, by),
    );
    if (err) setError(err);
    else onClose();
  };
  return (
    <Modal title={`${titles[kind]}: ${item.name}`} onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-3">
        <p className="text-sm text-slate-400">
          {item.onHand} on hand · {item.reserved} on loan · {available(item)} available
        </p>
        <Field label={kind === 'count' ? 'Counted quantity' : 'Quantity'}>{(id) => <input id={id} inputMode="numeric" className={inputCls} value={qty} onChange={(e) => setQty(e.target.value)} />}</Field>
        <Field label="Note (optional)">{(id) => <input id={id} className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        <ErrorLine error={error} />
        <Actions onClose={onClose} label="Save" />
      </form>
    </Modal>
  );
}

export function OrderModal({ items, itemId, onClose }: { items: Item[]; itemId?: string; onClose: () => void }) {
  const first = items.find((i) => i.id === itemId) ?? items[0];
  const [id, setId] = useState(first?.id ?? '');
  const [qty, setQty] = useState(first ? String(Math.max(1, first.reorderPoint * 2 - first.onHand)) : '1');
  const [supplier, setSupplier] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const err = run((db) => createOrder(db, id, num(qty), supplier));
    if (err) setError(err);
    else onClose();
  };
  return (
    <Modal title="New purchase order" onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-3">
        <Field label="Item">
          {(fid) => (
            <select id={fid} className={inputCls} value={id} onChange={(e) => setId(e.target.value)}>
              {items.map((i) => <option key={i.id} value={i.id}>{i.sku} · {i.name}</option>)}
            </select>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Quantity">{(fid) => <input id={fid} inputMode="numeric" className={inputCls} value={qty} onChange={(e) => setQty(e.target.value)} />}</Field>
          <Field label="Supplier">{(fid) => <input id={fid} className={inputCls} value={supplier} onChange={(e) => setSupplier(e.target.value)} />}</Field>
        </div>
        <ErrorLine error={error} />
        <Actions onClose={onClose} label="Create order" />
      </form>
    </Modal>
  );
}

export function LoanModal({ items, onClose }: { items: Item[]; onClose: () => void }) {
  const lendable = items.filter((i) => available(i) > 0);
  const [f, setF] = useState({ itemId: lendable[0]?.id ?? '', borrower: '', reference: '', assetTag: '', issuedOn: today(), dueOn: plusDays(30) });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const err = run((db, by) => issueLoan(db, f, by));
    if (err) setError(err);
    else onClose();
  };
  return (
    <Modal title="Lend an item" onClose={onClose}>
      {lendable.length === 0 ? (
        <p className="text-sm text-slate-400">Nothing is available to lend. Receive stock or wait for a return.</p>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-3">
          <Field label="Item">
            {(id) => (
              <select id={id} className={inputCls} value={f.itemId} onChange={set('itemId')}>
                {lendable.map((i) => <option key={i.id} value={i.id}>{i.sku} · {i.name} ({available(i)} available)</option>)}
              </select>
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Borrower">{(id) => <input id={id} className={inputCls} value={f.borrower} onChange={set('borrower')} />}</Field>
            <Field label="Staff or student no.">{(id) => <input id={id} className={inputCls} value={f.reference} onChange={set('reference')} />}</Field>
          </div>
          <Field label="Asset tag (optional)">{(id) => <input id={id} className={inputCls} value={f.assetTag} onChange={set('assetTag')} />}</Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Issued">{(id) => <input id={id} type="date" className={inputCls} value={f.issuedOn} onChange={set('issuedOn')} />}</Field>
            <Field label="Due back">{(id) => <input id={id} type="date" className={inputCls} value={f.dueOn} onChange={set('dueOn')} />}</Field>
          </div>
          <ErrorLine error={error} />
          <Actions onClose={onClose} label="Lend" />
        </form>
      )}
    </Modal>
  );
}
