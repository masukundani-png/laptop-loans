import { useSyncExternalStore } from 'react';
import { onDataChange, publish, read, type InventoryShare, type ProcurementShare } from './lib/kmeSuite';
import { applyReceipts, available, incomingUnits, type Result } from './inventory';
import { emptyDb, sampleDb } from './seed';
import type { Db } from './types';
import { setLiveIds } from './ids';
import { liveMode, supabase } from './lib/supabase';
import { fetchAll, persist, type Client } from './remote';
import { getUser } from './session';

setLiveIds(liveMode);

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
  if (liveMode) {
    listeners.forEach((l) => l());
    shareWithSuite(db);
    return;
  }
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

// ---- Live mode (Supabase) ----
let syncError: string | null = null;
let queue: Promise<void> = Promise.resolve();
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
const client = supabase as unknown as Client | null;

async function refresh(): Promise<void> {
  if (!client) return;
  try {
    cache = (await fetchAll(client)).db;
    listeners.forEach((l) => l());
    shareWithSuite(cache);
  } catch (e) {
    syncError = e instanceof Error ? e.message : 'Could not load data';
    listeners.forEach((l) => l());
  }
}

/** Start loading from the server once someone is signed in, and keep the data fresh while the app is open. */
export function startLive(): () => void {
  if (!supabase || !client) return () => {};
  void refresh();
  const soon = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => void refresh(), 400);
  };
  const channel = supabase.channel('inventory-changes');
  for (const table of ['inv_items', 'inv_movements', 'inv_orders', 'inv_loans', 'proc_receipts']) channel.on('postgres_changes', { event: '*', schema: 'public', table }, soon);
  channel.subscribe();
  return () => void supabase?.removeChannel(channel);
}

function saveRemote(prev: Db, next: Db): void {
  if (!client) return;
  syncError = null;
  queue = queue.then(async () => {
    try {
      await persist(client, prev, next);
    } catch (e) {
      syncError = e instanceof Error ? e.message : 'Could not save';
    }
    await refresh(); // success: pick up server-set fields; failure: roll back to what the server holds
  });
}

export const useSyncError = (): string | null => useSyncExternalStore(subscribe, () => syncError);

export const useDb = (): Db => useSyncExternalStore(subscribe, load);

/** Adds deliveries received in KME Procurement to stock. Safe to call repeatedly. */
export function syncProcurement(): void {
  if (liveMode) return; // live mode applies Procurement receipts on the server
  const receipts = read<ProcurementShare>('procurement')?.data.receipts ?? [];
  const db = load();
  const next = applyReceipts(db, receipts);
  if (next !== db) commit(next);
}
/** Call once when signed in; returns an unsubscribe function. */
export function watchProcurement(): () => void {
  if (liveMode) return startLive();
  syncProcurement();
  return onDataChange(syncProcurement);
}
export const actor = () => getUser()?.name ?? 'Unknown user';

/** Runs a pure rule against the current data and saves the result. Returns an error message or null. */
export function run(fn: (db: Db, by: string) => Result): string | null {
  const r = fn(load(), actor());
  if (!r.ok) return r.error;
  const prev = load();
  commit(r.db);
  if (liveMode) saveRemote(prev, r.db);
  return null;
}

export const loadSample = () => {
  if (!liveMode) commit(sampleDb(actor()));
};
export const clearAll = () => {
  if (!liveMode) commit(emptyDb());
};
export { available };
