import { useMemo, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, ClipboardCheck, Download, Pencil, Plus, Search } from 'lucide-react';
import type { Db, Item, MovementType } from '../types';
import { available, incomingUnits, isOverdue, needsReorder, statusOf, toCsv, totals } from '../inventory';
import { run, loadSample } from '../store';
import { liveMode } from '../lib/supabase';
import { cancelOrder, receiveOrder, returnLoan } from '../inventory';
import { EmptyState, ErrorLine, StatusBadge, ghostBtn, inputCls, money, primaryBtn, when } from './ui';
import { ItemModal, LoanModal, MoveModal, OrderModal, type MoveKind } from './Forms';

const today = () => new Date().toISOString().slice(0, 10);
const NoData = () => (
  <EmptyState title="No stock yet" body={liveMode ? 'Add your first item to start tracking stock, orders and loans.' : 'Add your first item, or load a sample dataset to see how stock, orders and loans work together.'}>
    {!liveMode && <button type="button" onClick={loadSample} className={primaryBtn}>Load sample inventory</button>}
  </EmptyState>
);

export function Overview({ db, onOrder, onGo }: { db: Db; onOrder: (id: string) => void; onGo: (v: 'items' | 'loans') => void }) {
  const t = totals(db);
  const reorder = needsReorder(db);
  const overdue = db.loans.filter((l) => isOverdue(l, today()));
  if (!db.items.length) return <NoData />;
  const tile = (label: string, value: string, sub: string, warn = false) => (
    <div className="surface-panel rounded-xl p-4">
      <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-slate-400">{label}</p>
      <p className={`mt-1 text-2xl font-semibold ${warn ? 'text-amber-300' : 'text-white'}`}>{value}</p>
      <p className="text-xs text-slate-500">{sub}</p>
    </div>
  );
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        {tile('Stock value', money(t.valuation), `${t.lines} stock lines`)}
        {tile('Low stock', String(t.low), 'at or under reorder point', t.low > 0)}
        {tile('Out of stock', String(t.out), 'none available', t.out > 0)}
        {tile('Open orders', String(t.openOrders), 'purchase orders')}
        {tile('On loan', String(t.onLoan), `${overdue.length} overdue`, overdue.length > 0)}
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        <section className="surface-panel rounded-xl p-5" aria-label="Needs reorder">
          <h2 className="text-base font-semibold text-white">Needs reorder</h2>
          {reorder.length === 0 ? (
            <p className="mt-3 text-sm text-slate-400">Nothing to reorder: every low item already has an open order.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-800">
              {reorder.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-sm text-slate-100">{i.name}</p>
                    <p className="text-xs text-slate-500">{i.sku} · {i.onHand} on hand, reorder at {i.reorderPoint}</p>
                  </div>
                  <button type="button" onClick={() => onOrder(i.id)} className={ghostBtn}>Order</button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="surface-panel rounded-xl p-5" aria-label="Overdue loans">
          <h2 className="text-base font-semibold text-white">Overdue loans</h2>
          {overdue.length === 0 ? (
            <p className="mt-3 text-sm text-slate-400">No loans are overdue.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-800">
              {overdue.map((l) => (
                <li key={l.id} className="py-2.5">
                  <p className="text-sm text-slate-100">{l.borrower} · {l.itemName}</p>
                  <p className="text-xs text-rose-300">{l.assetTag || 'No tag'} · due {l.dueOn}</p>
                </li>
              ))}
            </ul>
          )}
          <button type="button" onClick={() => onGo('loans')} className={`${ghostBtn} mt-3`}>Open loans</button>
        </section>
      </div>
    </div>
  );
}

export function ItemsView({ db, onOrder }: { db: Db; onOrder: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'all' | 'ok' | 'low' | 'out'>('all');
  const [modal, setModal] = useState<{ kind: 'edit'; item?: Item } | { kind: 'move'; item: Item; move: MoveKind } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = useMemo(
    () => db.items.filter((i) => (status === 'all' || statusOf(i) === status) && `${i.sku} ${i.name} ${i.category} ${i.warehouse}`.toLowerCase().includes(q.toLowerCase())),
    [db.items, q, status],
  );
  const exportCsv = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([toCsv(db)], { type: 'text/csv;charset=utf-8' }));
    a.download = 'kme-inventory.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="space-y-4">
      <div className="surface-panel flex flex-wrap items-center gap-3 rounded-xl p-4">
        <div className="relative min-w-[200px] max-w-xs flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input aria-label="Search items" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search SKU, name, category" className={`${inputCls} pl-9`} />
        </div>
        <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className={`${inputCls} !w-auto`}>
          <option value="all">All statuses</option><option value="ok">In stock</option><option value="low">Low</option><option value="out">Out</option>
        </select>
        <div className="ml-auto flex gap-2">
          <button type="button" onClick={exportCsv} disabled={!db.items.length} className={ghostBtn}><Download className="h-3.5 w-3.5" />CSV</button>
          <button type="button" onClick={() => setModal({ kind: 'edit' })} className={primaryBtn}><Plus className="h-3.5 w-3.5" />Add item</button>
        </div>
      </div>
      <ErrorLine error={error} />
      {!db.items.length ? <NoData /> : rows.length === 0 ? (
        <EmptyState title="No matches" body="No item matches that search or filter." />
      ) : (
        <div className="surface-panel overflow-x-auto rounded-xl">
          <table className="w-full text-left text-sm">
            <thead className="font-mono text-[11px] uppercase tracking-[0.14em] text-slate-400">
              <tr>{['Item', 'On hand', 'On loan', 'Available', 'Reorder at', 'Value', 'Status', ''].map((h) => <th key={h} className="whitespace-nowrap px-3 py-3 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {rows.map((i) => (
                <tr key={i.id}>
                  <td className="min-w-[210px] px-3 py-3"><p className="text-slate-100">{i.name}</p><p className="text-xs text-slate-500">{i.sku} · {i.category} · {i.warehouse}</p></td>
                                    <td className="px-3 py-3 tabular-nums">{i.onHand}</td>
                  <td className="px-3 py-3 tabular-nums">{i.reserved}</td>
                  <td className="px-3 py-3 tabular-nums">{available(i)}{incomingUnits(db, i.id) > 0 && <span className="ml-1 text-xs text-sky-300">+{incomingUnits(db, i.id)} due</span>}</td>
                  <td className="px-3 py-3 tabular-nums">{i.reorderPoint}</td>
                  <td className="px-3 py-3 tabular-nums">{money(i.onHand * i.unitCost)}</td>
                  <td className="px-3 py-3"><StatusBadge status={statusOf(i)} /></td>
                  <td className="px-3 py-3">
                    <div className="flex gap-1.5">
                      <button type="button" title="Receive stock" aria-label={`Receive ${i.name}`} onClick={() => setModal({ kind: 'move', item: i, move: 'receive' })} className={`${ghostBtn} !px-2`}><ArrowDownToLine className="h-3.5 w-3.5" /></button>
                      <button type="button" title="Issue stock" aria-label={`Issue ${i.name}`} onClick={() => setModal({ kind: 'move', item: i, move: 'issue' })} className={`${ghostBtn} !px-2`}><ArrowUpFromLine className="h-3.5 w-3.5" /></button>
                      <button type="button" title="Stock count" aria-label={`Count ${i.name}`} onClick={() => setModal({ kind: 'move', item: i, move: 'count' })} className={`${ghostBtn} !px-2`}><ClipboardCheck className="h-3.5 w-3.5" /></button>
                      <button type="button" title="Edit" aria-label={`Edit ${i.name}`} onClick={() => setModal({ kind: 'edit', item: i })} className={`${ghostBtn} !px-2`}><Pencil className="h-3.5 w-3.5" /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {modal?.kind === 'edit' && <ItemModal item={modal.item} onClose={() => setModal(null)} />}
      {modal?.kind === 'move' && <MoveModal item={modal.item} kind={modal.move} onClose={() => setModal(null)} />}
    </div>
  );
}

const MOVE_LABEL: Record<MovementType, string> = { receive: 'Received', issue: 'Issued', adjust: 'Counted', loan: 'Loaned', return: 'Returned' };
export function MovementsView({ db }: { db: Db }) {
  if (!db.movements.length) return <EmptyState title="No movements yet" body="Receiving, issuing, counting, loaning and returning stock all appear here." />;
  return (
    <div className="surface-panel overflow-x-auto rounded-xl">
      <table className="w-full text-left text-sm">
        <thead className="font-mono text-[11px] uppercase tracking-[0.14em] text-slate-400">
          <tr>{['When', 'Item', 'Type', 'Change', 'Note', 'By'].map((h) => <th key={h} className="whitespace-nowrap px-3 py-3 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-800">
          {db.movements.map((m) => (
            <tr key={m.id}>
              <td className="whitespace-nowrap px-3 py-3 text-slate-400">{when(m.at)}</td>
              <td className="px-3 py-3 text-slate-100">{m.itemName}</td>
              <td className="px-3 py-3">{MOVE_LABEL[m.type]}</td>
              <td className={`px-3 py-3 tabular-nums ${m.qty > 0 ? 'text-emerald-300' : m.qty < 0 ? 'text-rose-300' : 'text-slate-500'}`}>{m.qty > 0 ? `+${m.qty}` : m.qty === 0 ? '–' : m.qty}</td>
              <td className="px-3 py-3 text-slate-300">{m.note}</td>
              <td className="px-3 py-3 text-slate-400">{m.by}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function OrdersView({ db, onNew }: { db: Db; onNew: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const name = (id: string) => db.items.find((i) => i.id === id)?.name ?? 'Deleted item';
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><button type="button" onClick={onNew} disabled={!db.items.length} className={primaryBtn}><Plus className="h-3.5 w-3.5" />New order</button></div>
      <ErrorLine error={error} />
      {!db.orders.length ? <EmptyState title="No purchase orders" body="Order from the Needs reorder list on the Overview, or create one here. Receiving an order adds the stock." /> : (
        <div className="surface-panel overflow-x-auto rounded-xl">
          <table className="w-full text-left text-sm">
            <thead className="font-mono text-[11px] uppercase tracking-[0.14em] text-slate-400"><tr>{['Order', 'Item', 'Qty', 'Supplier', 'Status', ''].map((h) => <th key={h} className="whitespace-nowrap px-3 py-3 font-medium">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-800">
              {db.orders.map((o) => (
                <tr key={o.id}>
                  <td className="px-3 py-3 font-mono text-slate-300">{o.number}</td>
                  <td className="px-3 py-3 text-slate-100">{name(o.itemId)}</td>
                  <td className="px-3 py-3 tabular-nums">{o.qty}</td>
                  <td className="px-3 py-3 text-slate-300">{o.supplier}</td>
                  <td className="px-3 py-3">{o.status}</td>
                  <td className="px-3 py-3">
                    {o.status === 'Open' && (
                      <div className="flex gap-1.5">
                        <button type="button" onClick={() => setError(run((d, by) => receiveOrder(d, o.id, by)))} className={ghostBtn}>Receive</button>
                        <button type="button" onClick={() => setError(run((d) => cancelOrder(d, o.id)))} className={ghostBtn}>Cancel</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function LoansView({ db }: { db: Db }) {
  const [open, setOpen] = useState(false);
  const [show, setShow] = useState<'open' | 'all'>('open');
  const [error, setError] = useState<string | null>(null);
  const rows = db.loans.filter((l) => show === 'all' || !l.returnedOn);
  return (
    <div className="space-y-4">
      <div className="surface-panel flex items-center gap-3 rounded-xl p-4">
        <select aria-label="Which loans" value={show} onChange={(e) => setShow(e.target.value as 'open' | 'all')} className={`${inputCls} !w-auto`}>
          <option value="open">Out on loan</option><option value="all">All, including returned</option>
        </select>
        <button type="button" onClick={() => setOpen(true)} disabled={!db.items.length} className={`${primaryBtn} ml-auto`}><Plus className="h-3.5 w-3.5" />Lend an item</button>
      </div>
      <ErrorLine error={error} />
      {!rows.length ? <EmptyState title="Nothing on loan" body="Lend a laptop, tablet or any other item to a person. It is held back from available stock until it comes back." /> : (
        <div className="surface-panel overflow-x-auto rounded-xl">
          <table className="w-full text-left text-sm">
            <thead className="font-mono text-[11px] uppercase tracking-[0.14em] text-slate-400"><tr>{['Borrower', 'Item', 'Asset tag', 'Issued', 'Due', 'Status', ''].map((h) => <th key={h} className="whitespace-nowrap px-3 py-3 font-medium">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-800">
              {rows.map((l) => {
                const late = isOverdue(l, today());
                return (
                  <tr key={l.id}>
                    <td className="px-3 py-3"><p className="text-slate-100">{l.borrower}</p><p className="text-xs text-slate-500">{l.reference}</p></td>
                    <td className="px-3 py-3 text-slate-300">{l.itemName}</td>
                    <td className="px-3 py-3 font-mono text-slate-300">{l.assetTag || '–'}</td>
                    <td className="px-3 py-3 text-slate-400">{l.issuedOn}</td>
                    <td className="px-3 py-3 text-slate-400">{l.dueOn || '–'}</td>
                    <td className="px-3 py-3">{l.returnedOn ? <span className="text-slate-400">Returned {l.returnedOn}</span> : late ? <span className="text-rose-300">Overdue</span> : <span className="text-emerald-300">On loan</span>}</td>
                    <td className="px-3 py-3">{!l.returnedOn && <button type="button" onClick={() => setError(run((d, by) => returnLoan(d, l.id, today(), by)))} className={ghostBtn}>Mark returned</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {open && <LoanModal items={db.items} onClose={() => setOpen(false)} />}
    </div>
  );
}

export { OrderModal };
