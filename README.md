# KME Inventory

**Live demo:** https://masukundani-png.github.io/laptop-loans/ (sample data in your browser)  
**Portfolio:** https://masukundani-png.github.io/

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

## Live mode with Supabase (real accounts and server storage)

With no keys this app runs as a demo: data and sign-in live in the browser. With a Supabase project it uses real accounts and keeps data on the server, so everyone sees the same records.

**Not yet tested against a real Supabase project.** The SQL (tables, row-level security, triggers) is tested locally against Postgres in `supabase/tests/policies.check.mjs`; the browser code is unit-tested with a fake client. Try it with test data first.

1. Create a project at supabase.com. In Authentication, turn on email sign-in and set the Site URL to `https://masukundani-png.github.io`.
2. In the SQL editor run, in order: `supabase/migrations/0001_profiles.sql`, then `supabase/migrations/0002_inventory.sql`. Both are safe to run again. Use the same Supabase project as the other KME apps so one account works everywhere. If you use KME Procurement, run its migration too (before or after this one).
3. In Authentication, add the users. Everyone starts as **Manager**. Make the first Owner in the SQL editor:
   `update public.profiles set role = 'Owner' where email = 'you@example.com';`
   After that only an Owner can change roles.
4. In this repository open Settings, Secrets and variables, Actions, Variables, and add `VITE_SUPABASE_URL` (Project URL) and `VITE_SUPABASE_ANON_KEY` (the anon / publishable key). Re-run the Pages workflow.
5. The anon key is meant to be public: what each person can do is decided by row-level security in the database. Never put the service_role key in this app or in GitHub variables.

What the database enforces whatever the browser sends: on-hand and on-loan counts can only change through a stock movement, a loan or a received order, never by editing the item; you cannot issue more than is available or count below what is on loan; every unit lent is tracked and an asset tag cannot be out twice; movements cannot be edited or deleted; receiving an order adds its stock exactly once.

**Procurement link:** in live mode, goods received in KME Procurement are added to stock by the server (matching on SKU, each receipt once, and an unknown SKU waits until you add the item). This works because both apps share one Supabase project. Stock adjustments are stored as a change from the current count, so two people counting at once add up rather than overwrite.

Deleting an item also deletes its movement history, orders and loans.
