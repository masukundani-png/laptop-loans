# KME Inventory

Inventory workspace for small and medium businesses: stock levels with reorder points, stock movements, purchase orders and item loans. It started as a laptop-loan tracker; loans are now one tab of the app, and the original Python tool lives in [`legacy/`](legacy/README.md).

Part of the KME suite (CRM, Projects, HR, Accounting, BI). One sign-in covers every app, and this app publishes its stock to the shared store so KME BI shows live inventory.

## Features

- **Items:** SKU, category, warehouse, quantity on hand, reorder point and unit cost. Search, filter by status, export CSV.
- **Stock movements:** receive, issue and stock-count, each logged with who and when. On-hand changes always go through a movement, so the log is complete.
- **Purchase orders:** create from the Needs reorder list; receiving an order adds the stock; open orders count as incoming.
- **Loans:** lend an item to a person with an asset tag and due date. A loaned unit is held back from available stock until it is returned. Overdue loans show on the Overview.
- **Rules:** no negative stock, no issuing more than is available, no counting below units on loan, unique SKUs, one open loan per asset tag.

## Run it

```
npm install --legacy-peer-deps
npm run dev      # http://localhost:3000
npm run lint     # typecheck
npm test         # stock rules
npm run build    # set VITE_BASE=/laptop-loans/ for GitHub Pages
```

Demo sign-in: `owner@kme.app` or `manager@kme.app`, password `demo1234`, or "Enter demo mode". Use "Load sample inventory" for fictional data.

## How it connects to the other KME apps

All KME apps are served from one origin, so they share browser storage. `src/lib/kmeSuite.ts` (an identical copy lives in each KME repo) holds the shared session and the shared data store. After every change this app publishes the `inventory` domain; KME BI reads it. Data stays in the browser and nothing is sent to a server. To go live, replace the bodies of the functions in `kmeSuite.ts` with Supabase calls.

## Limits

- Demo data only: stored in this browser, cleared with the site data.
- One warehouse list (North Hub, West Depot, Central Vault); no multi-currency; no barcode scanning or CSV import yet.
- Loan agreement documents (the `.docx` and PDF generator) are only in the legacy Python tool.
