import { useSyncExternalStore } from 'react';
import { getUser, onDataChange, publish, read, type InventoryShare, type ProcurementShare } from './lib/kmeSuite';
import { applyReceipts, available, incomingUnits, type Result } from './inventory';
import { emptyDb, sampleDb } from './seed';
import type { Db } from './types';

const KEY = 'kme-inventory:v1';
const listeners = new Set<() => void>();
let cache: Db | null = null;

function load(): Db {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(KEY);
    cache = raw ? { ...emptyDb(), ...(JSON.parse(raw) as Db) } : emptyDb();
  } catch {
    cache = emptyDb();
  }
  return cache;
}

function commit(db: Db): void {
  cache = db;
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
  } catch {
    /* storage full or blocked: keep working in memory */
  }
  listeners.forEach((l) => l());
  shareWithSuite(db);
}

/** Publishes stock levels so KME BI (and other KME apps) can use them. */
export function shareWithSuite(db: Db = load()): void {
  const share: InventoryShare = {
    items: db.items.map((i) => ({
      id: i.id,
      sku: i.sku,
      name: i.name,
      category: i.category,
      warehouse: i.warehouse,
      onHand: i.onHand,
      reserved: i.reserved,
      reorderPoint: i.reorderPoint,
      unitCost: i.unitCost,
      incomingPoUnits: incomingUnits(db, i.id),
    })),
  };
  publish('inventory', share, 'KME Inventory');
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) {
      cache = null;
      l();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
};

export const useDb = (): Db => useSyncExternalStore(subscribe, load);

/** Adds deliveries received in KME Procurement to stock. Safe to call repeatedly. */
export function syncProcurement(): void {
  const receipts = read<ProcurementShare>('procurement')?.data.receipts ?? [];
  const db = load();
  const next = applyReceipts(db, receipts);
  if (next !== db) commit(next);
}
/** Call once when signed in; returns an unsubscribe function. */
export function watchProcurement(): () => void {
  syncProcurement();
  return onDataChange(syncProcurement);
}
export const actor = () => getUser()?.name ?? 'Unknown user';

/** Runs a pure rule against the current data and saves the result. Returns an error message or null. */
export function run(fn: (db: Db, by: string) => Result): string | null {
  const r = fn(load(), actor());
  if (!r.ok) return r.error;
  commit(r.db);
  return null;
}

export const loadSample = () => commit(sampleDb(actor()));
export const clearAll = () => commit(emptyDb());
export { available };
