export const WAREHOUSES = ['North Hub', 'West Depot', 'Central Vault'] as const;
export type Warehouse = (typeof WAREHOUSES)[number];

export type StockStatus = 'ok' | 'low' | 'out';
export type MovementType = 'receive' | 'issue' | 'adjust' | 'loan' | 'return';
export type PoStatus = 'Open' | 'Received' | 'Cancelled';

export interface Item {
  id: string;
  sku: string;
  name: string;
  category: string;
  warehouse: Warehouse;
  onHand: number;
  /** Units out on loan (kept in step with open loans). */
  reserved: number;
  reorderPoint: number;
  unitCost: number;
}

export interface Movement {
  id: string;
  itemId: string;
  itemName: string;
  type: MovementType;
  /** Signed change to on-hand units (loans and returns do not change on-hand). */
  qty: number;
  note: string;
  at: string;
  by: string;
}

export interface PurchaseOrder {
  id: string;
  number: string;
  itemId: string;
  qty: number;
  supplier: string;
  status: PoStatus;
  createdAt: string;
  receivedAt?: string;
}

export interface Loan {
  id: string;
  itemId: string;
  itemName: string;
  borrower: string;
  reference: string;
  assetTag: string;
  issuedOn: string;
  dueOn: string;
  returnedOn?: string;
}

export interface Db {
  items: Item[];
  movements: Movement[];
  orders: PurchaseOrder[];
  loans: Loan[];
  seq: number;
  /** Ids of KME Procurement goods receipts already added to stock. */
  appliedReceipts?: string[];
}

export type View = 'overview' | 'items' | 'movements' | 'orders' | 'loans';
