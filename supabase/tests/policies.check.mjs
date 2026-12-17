import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
// Runs the migrations on an in-memory Postgres with stand-ins for Supabase's auth and storage, then tries to break the rules.

const OWN='11111111-1111-1111-1111-111111111111',MGR='22222222-2222-2222-2222-222222222222',MGR2='44444444-4444-4444-4444-444444444444',NOBODY='33333333-3333-3333-3333-333333333333';
let pass=0,fail=0;
const db=new PGlite();
async function as(uid){await db.exec('reset role');if(uid){await db.query("select set_config('request.jwt.claim.sub',$1,false)",[uid]);await db.exec('set role authenticated');}else{await db.query("select set_config('request.jwt.claim.sub','',false)");await db.exec('set role anon');}}
async function ok(name,fn){try{await fn();pass++;console.log('  ok  ',name)}catch(e){fail++;console.log('  FAIL',name,'-',e.message)}}
async function rejects(name,sql,params,re){await ok(name,async()=>{let err=null;try{await db.query(sql,params||[])}catch(e){err=e}if(!err)throw new Error('expected an error');if(re&&!re.test(err.message))throw new Error('wrong error: '+err.message)})}
async function zero(name,sql,params){await ok(name,async()=>{const r=await db.query(sql,params||[]);if((r.affectedRows??r.rows.length)!==0)throw new Error('expected 0 rows, got '+(r.affectedRows??r.rows.length))})}
(async()=>{
await db.exec(`
create role anon nologin; create role authenticated nologin;
grant usage on schema public to anon, authenticated;
create schema auth; create schema storage;
grant usage on schema auth, storage to anon, authenticated;
create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
grant execute on function auth.uid() to anon, authenticated;
create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint);
create table storage.objects(id uuid default gen_random_uuid() primary key, bucket_id text, name text, owner uuid);
alter table storage.objects enable row level security;
grant select, insert on storage.objects to authenticated;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
grant execute on function storage.foldername(text) to authenticated;
`);
for (const f of ['0001_profiles.sql', '0002_inventory.sql', '0001_profiles.sql']) await db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
await db.exec(`insert into auth.users(id,email) values ('${OWN}','owner@x.co'),('${MGR}','mgr@x.co'),('${MGR2}','mgr2@x.co'),('${NOBODY}','none@x.co');`);
await db.exec(`delete from public.profiles where id='${NOBODY}'; update public.profiles set role='Owner' where id='${OWN}';`);
console.log('profiles:',(await db.query('select email,role from public.profiles order by email')).rows.map(r=>r.email+':'+r.role).join(' '));

console.log('\nprofiles');
await as(MGR);
await zero('manager cannot promote self',`update public.profiles set role='Owner' where id='${MGR}'`);
await as(NOBODY);
await ok('user without profile sees no profiles',async()=>{if((await db.query('select * from public.profiles')).rows.length)throw new Error('saw rows')});


const q=async(sql,p)=>(await db.query(sql,p)).rows;
const item=async(id)=>(await q('select * from public.inv_items where id=$1',[id]))[0];
let it,it2;
console.log('\ninventory');
await as(MGR);
await ok('add item: server ignores sent stock counts',async()=>{it=(await q("insert into public.inv_items(sku,name,warehouse,on_hand,reserved,reorder_point,unit_cost) values ('LT-1','Laptop','North Hub',99,50,2,100) returning *"))[0];if(it.on_hand!==0||it.reserved!==0)throw new Error(JSON.stringify(it))});
await rejects('duplicate SKU (any case) rejected',"insert into public.inv_items(sku,name,warehouse) values (' lt-1 ','x','North Hub')",[],/unique|duplicate/);
await rejects('unknown warehouse rejected',"insert into public.inv_items(sku,name,warehouse) values ('X','x','Moon')",[],/check/);
await ok('cannot edit on_hand directly',async()=>{await db.query(`update public.inv_items set on_hand=500, name='Laptop 14' where id='${it.id}'`);const r=await item(it.id);if(r.on_hand!==0||r.name!=='Laptop 14')throw new Error(JSON.stringify(r))});
await rejects('issue from empty stock rejected',`insert into public.inv_movements(item_id,type,qty) values ('${it.id}','issue',-1)`,[],/Only 0 available/);
await ok('opening stock via receive movement',async()=>{const m=(await q(`insert into public.inv_movements(item_id,type,qty,note,by_id) values ('${it.id}','receive',5,'Opening stock','${OWN}') returning by_id`))[0];if(m.by_id!==MGR)throw new Error('by spoofed');if((await item(it.id)).on_hand!==5)throw new Error('on_hand')});
await rejects('receive needs positive qty',`insert into public.inv_movements(item_id,type,qty) values ('${it.id}','receive',-3)`,[],/above zero/);
await rejects('loan movement cannot be forged',`insert into public.inv_movements(item_id,type,qty) values ('${it.id}','loan',0)`,[],/through the loans list/);
await ok('issue reduces stock',async()=>{await db.query(`insert into public.inv_movements(item_id,type,qty) values ('${it.id}','issue',-2)`);if((await item(it.id)).on_hand!==3)throw new Error('on_hand')});
await rejects('adjust of zero rejected',`insert into public.inv_movements(item_id,type,qty) values ('${it.id}','adjust',0)`,[],/matches/);
let loan;
await ok('loan reserves a unit and logs a movement',async()=>{loan=(await q(`insert into public.inv_loans(item_id,borrower,asset_tag,issued_on,due_on,returned_on) values ('${it.id}','Zanele','TAG-1','2026-03-01','2026-03-10','2026-03-02') returning *`))[0];if(loan.returned_on)throw new Error('returned_on set');if((await item(it.id)).reserved!==1)throw new Error('reserved');const m=await q("select note from public.inv_movements where type='loan'");if(!/Zanele \(TAG-1\)/.test(m[0]?.note||''))throw new Error('no loan movement')});
await rejects('same asset tag cannot be loaned twice',`insert into public.inv_loans(item_id,borrower,asset_tag,issued_on) values ('${it.id}','Other','tag-1','2026-03-01')`,[],/already out on loan|unique|duplicate/);
await rejects('due date before issue date rejected',`insert into public.inv_loans(item_id,borrower,issued_on,due_on) values ('${it.id}','B','2026-03-05','2026-03-01')`,[],/due date/);
await rejects('count cannot drop below units on loan',`insert into public.inv_movements(item_id,type,qty) values ('${it.id}','adjust',-3)`,[],/out on loan/);
await rejects('issue cannot dip into units on loan',`insert into public.inv_movements(item_id,type,qty) values ('${it.id}','issue',-3)`,[],/Only 2 available/);
await ok('lend every available unit then refuse more',async()=>{await db.query(`insert into public.inv_loans(item_id,borrower,issued_on) values ('${it.id}','B','2026-03-01')`);await db.query(`insert into public.inv_loans(item_id,borrower,issued_on) values ('${it.id}','C','2026-03-01')`);let e=null;try{await db.query(`insert into public.inv_loans(item_id,borrower,issued_on) values ('${it.id}','D','2026-03-01')`)}catch(x){e=x}if(!e||!/None available/.test(e.message))throw new Error('expected none available: '+(e&&e.message))});
await rejects('cannot delete an item with loans out',`delete from public.inv_items where id='${it.id}'`,[],/open loans/);
await ok('return a loan frees the unit; only returned_on can change',async()=>{await db.query(`update public.inv_loans set returned_on='2026-03-04', borrower='Hacker' where id='${loan.id}'`);const r=(await q('select borrower, returned_on from public.inv_loans where id=$1',[loan.id]))[0];if(r.borrower!=='Zanele'||!r.returned_on)throw new Error(JSON.stringify(r));if((await item(it.id)).reserved!==2)throw new Error('reserved')});
await rejects('loan cannot be returned twice',`update public.inv_loans set returned_on='2026-03-05' where id='${loan.id}'`,[],/already returned/);
console.log('  -- purchase orders');
let po;
await ok('order starts open whatever is sent',async()=>{po=(await q(`insert into public.inv_orders(item_id,qty,supplier,status,received_at) values ('${it.id}',10,'Dell','Received',now()) returning *`))[0];if(po.status!=='Open'||po.received_at)throw new Error(JSON.stringify(po))});
await rejects('order qty must be positive',`insert into public.inv_orders(item_id,qty,supplier) values ('${it.id}',0,'Dell')`,[],/check/);
await ok('editing order quantity is ignored',async()=>{await db.query(`update public.inv_orders set qty=1, supplier='X' where id='${po.id}'`);const r=(await q('select qty,supplier from public.inv_orders where id=$1',[po.id]))[0];if(r.qty!==10||r.supplier!=='Dell')throw new Error(JSON.stringify(r))});
await ok('receiving an order adds stock and logs it once',async()=>{const before=(await item(it.id)).on_hand;await db.query(`update public.inv_orders set status='Received' where id='${po.id}'`);if((await item(it.id)).on_hand!==before+10)throw new Error('stock');const m=await q("select note from public.inv_movements where note like 'Received PO-%'");if(m.length!==1)throw new Error('movements '+m.length)});
await ok('setting Received again changes nothing',async()=>{const before=(await item(it.id)).on_hand;await db.query(`update public.inv_orders set status='Received' where id='${po.id}'`);if((await item(it.id)).on_hand!==before)throw new Error('stock added twice')});
await rejects('received order cannot be cancelled',`update public.inv_orders set status='Cancelled' where id='${po.id}'`,[],/Only open orders/);
await ok('open order can be cancelled',async()=>{const o=(await q(`insert into public.inv_orders(item_id,qty,supplier) values ('${it.id}',1,'Dell') returning id`))[0].id;await db.query(`update public.inv_orders set status='Cancelled' where id='${o}'`)});
console.log('  -- procurement receipts');
await as(null);
await db.exec('reset role');
for (const f of ['0001_profiles.sql','0002_procurement.sql']) await db.exec(fs.readFileSync(path.join(dir,'..','..','..','kme-procurement','supabase','migrations',f),'utf8'));
await as(MGR);
await ok('create procurement receipt for LT-1',async()=>{
 const s=(await q("insert into public.proc_suppliers(name) values ('Dell') returning id"))[0].id;
 await as(OWN);const r=(await q("insert into public.proc_requisitions(supplier_id,description,sku,qty,unit_cost,justification) values ($1,'L','LT-1',7,100,'n') returning id",[s]))[0].id;
 await as(MGR2);await db.query("update public.proc_requisitions set status='Approved' where id=$1",[r]);
 await as(MGR);const o=(await q("insert into public.proc_orders(requisition_id) values ($1) returning id",[r]))[0].id;
 await db.query("insert into public.proc_receipts(order_id,qty) values ($1,7)",[o]);
 const r2=(await q("insert into public.proc_requisitions(supplier_id,description,sku,qty,unit_cost,justification) values ($1,'Z','NOPE-9',2,10,'n') returning id",[s]))[0].id;
 await as(MGR2);await db.query("update public.proc_requisitions set status='Approved' where id=$1",[r2]);
 await as(MGR);const o2=(await q("insert into public.proc_orders(requisition_id) values ($1) returning id",[r2]))[0].id;
 await db.query("insert into public.proc_receipts(order_id,qty) values ($1,2)",[o2])});
await ok('apply adds the matching receipt to stock once',async()=>{const before=(await item(it.id)).on_hand;const n=(await q('select public.inv_apply_procurement() n'))[0].n;if(n!==1)throw new Error('applied '+n);if((await item(it.id)).on_hand!==before+7)throw new Error('stock');const n2=(await q('select public.inv_apply_procurement() n'))[0].n;if(n2!==0)throw new Error('applied twice: '+n2)});
await ok('a receipt for an unknown SKU waits until the item exists',async()=>{await db.query("insert into public.inv_items(sku,name,warehouse) values ('NOPE-9','Late item','West Depot')");const n=(await q('select public.inv_apply_procurement() n'))[0].n;if(n!==1)throw new Error('applied '+n)});
await as(NOBODY);
await rejects('non-staff cannot apply receipts','select public.inv_apply_procurement()',[],/Not allowed/);
await ok('non-staff sees no inventory data',async()=>{for(const t of['inv_items','inv_movements','inv_orders','inv_loans'])if((await q('select * from public.'+t)).length)throw new Error('saw '+t)});
await as(MGR);
await ok('item can be deleted when nothing is out or on order',async()=>{const i=(await q("insert into public.inv_items(sku,name,warehouse) values ('DEL-1','x','North Hub') returning id"))[0].id;const r=await db.query('delete from public.inv_items where id=$1',[i]);if(r.affectedRows!==1)throw new Error('not deleted')});
await rejects('movements cannot be edited',"update public.inv_movements set qty=1",[],/permission denied/);
await as(null);
await rejects('anonymous cannot read items','select * from public.inv_items',[],/permission denied/);
console.log('\n'+pass+' passed, '+fail+' failed');
process.exit(fail?1:0);
})();
