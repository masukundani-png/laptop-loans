import { addItem, createOrder, issueLoan, type Result } from './inventory';
import type { Db } from './types';

export const emptyDb = (): Db => ({ items: [], movements: [], orders: [], loans: [], seq: 0 });

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

/** Fictional sample stock for a small logistics and IT-services business. */
export function sampleDb(by: string): Db {
  let db = emptyDb();
  const step = (r: Result) => {
    if (r.ok) db = r.db;
  };
  const items: [string, string, string, Parameters<typeof addItem>[1]['warehouse'], number, number, number][] = [
    ['LT-LAT-14', 'Business laptop 14"', 'Laptops', 'Central Vault', 24, 6, 14_500],
    ['LT-TAB-10', 'Rugged tablet 10"', 'Tablets', 'Central Vault', 9, 4, 6_800],
    ['NET-SW-24', '24-port network switch', 'Networking', 'North Hub', 7, 5, 3_200],
    ['NET-AP-6', 'Wi-Fi 6 access point', 'Networking', 'North Hub', 3, 6, 2_100],
    ['SCN-RF-1', 'RFID handheld scanner', 'Warehouse', 'West Depot', 12, 8, 4_900],
    ['PRT-LBL-2', 'Thermal label printer', 'Warehouse', 'West Depot', 5, 3, 2_700],
    ['ACC-DOC-1', 'USB-C docking station', 'Accessories', 'Central Vault', 18, 10, 1_650],
    ['ACC-CHG-65', '65 W laptop charger', 'Accessories', 'Central Vault', 0, 10, 520],
  ];
  for (const [sku, name, category, warehouse, onHand, reorderPoint, unitCost] of items)
    step(addItem(db, { sku, name, category, warehouse, onHand, reorderPoint, unitCost }, by));
  const id = (sku: string) => db.items.find((i) => i.sku === sku)!.id;
  const people: [string, string, string, string, number][] = [
    ['Thabo Mokoena', 'EMP-1042', 'LT-0101', 'LT-LAT-14', -12],
    ['Lindiwe Dube', 'EMP-1057', 'LT-0102', 'LT-LAT-14', -40],
    ['Sipho Nkosi', 'EMP-1103', 'LT-0107', 'LT-LAT-14', -3],
    ['Ayesha Patel', 'EMP-1120', 'TB-0021', 'LT-TAB-10', -7],
  ];
  for (const [borrower, reference, assetTag, sku, daysAgo] of people)
    step(issueLoan(db, { itemId: id(sku), borrower, reference, assetTag, issuedOn: inDays(daysAgo), dueOn: inDays(daysAgo + 30) }, by));
  step(createOrder(db, id('NET-AP-6'), 10, 'Rack and Roll Supplies'));
  return db;
}
