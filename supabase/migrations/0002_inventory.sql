-- KME Inventory: items, a stock movement ledger, purchase orders and loans.
-- On-hand and on-loan counts are changed only by the database, as a result of movements and loans, so they cannot be edited directly.

create table if not exists public.inv_items (
  id uuid primary key default gen_random_uuid(),
  sku text not null check (length(trim(sku)) > 0),
  name text not null check (length(trim(name)) > 0),
  category text not null default 'General',
  warehouse text not null check (warehouse in ('North Hub', 'West Depot', 'Central Vault')),
  on_hand int not null default 0 check (on_hand >= 0),
  reserved int not null default 0 check (reserved >= 0),
  reorder_point int not null default 0 check (reorder_point >= 0),
  unit_cost numeric(14,2) not null default 0 check (unit_cost >= 0),
  created_at timestamptz not null default now(),
  check (reserved <= on_hand)
);
create unique index if not exists inv_items_sku_idx on public.inv_items (lower(trim(sku)));

create table if not exists public.inv_movements (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.inv_items (id) on delete cascade,
  type text not null check (type in ('receive', 'issue', 'adjust', 'loan', 'return')),
  qty int not null,
  note text not null default '',
  at timestamptz not null default now(),
  by_id uuid references public.profiles (id)
);
create index if not exists inv_movements_item_idx on public.inv_movements (item_id, at desc);

create table if not exists public.inv_orders (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity,
  item_id uuid not null references public.inv_items (id) on delete cascade,
  qty int not null check (qty > 0),
  supplier text not null check (length(trim(supplier)) > 0),
  status text not null default 'Open' check (status in ('Open', 'Received', 'Cancelled')),
  created_at timestamptz not null default now(),
  received_at timestamptz
);

create table if not exists public.inv_loans (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.inv_items (id) on delete cascade,
  borrower text not null check (length(trim(borrower)) > 0),
  reference text not null default '',
  asset_tag text not null default '',
  issued_on date not null,
  due_on date,
  returned_on date
);
create unique index if not exists inv_loans_open_tag_idx on public.inv_loans (lower(trim(asset_tag))) where returned_on is null and trim(asset_tag) <> '';

-- Procurement receipts already added to stock (each is applied once).
create table if not exists public.inv_applied_receipts (receipt_id uuid primary key, applied_at timestamptz not null default now());

create or replace function public.inv_item_guard() returns trigger
language plpgsql as
$$
begin
  if tg_op = 'INSERT' then
    new.on_hand := 0; new.reserved := 0; new.created_at := now();
    return new;
  end if;
  if coalesce(current_setting('kme.stock', true), '') <> 'on' then
    new.on_hand := old.on_hand; new.reserved := old.reserved;
  end if;
  new.created_at := old.created_at;
  return new;
end
$$;
drop trigger if exists inv_item_guard on public.inv_items;
create trigger inv_item_guard before insert or update on public.inv_items for each row execute function public.inv_item_guard();

create or replace function public.inv_item_delete_guard() returns trigger
language plpgsql as
$$
begin
  if old.reserved > 0 then raise exception 'Return the open loans for this item before deleting it.'; end if;
  if exists (select 1 from public.inv_orders where item_id = old.id and status = 'Open') then raise exception 'Cancel or receive the open purchase orders first.'; end if;
  return old;
end
$$;
drop trigger if exists inv_item_delete_guard on public.inv_items;
create trigger inv_item_delete_guard before delete on public.inv_items for each row execute function public.inv_item_delete_guard();

-- Quantity is a signed change: receive adds, issue removes, adjust is the difference from a stock count.
create or replace function public.inv_movement_guard() returns trigger
language plpgsql as
$$
declare i public.inv_items;
begin
  select * into i from public.inv_items where id = new.item_id for update;
  if not found then raise exception 'Item not found.'; end if;
  new.by_id := auth.uid(); new.at := now();
  if new.type in ('loan', 'return') then
    if coalesce(current_setting('kme.loanmove', true), '') <> 'on' then raise exception 'Loans and returns are recorded through the loans list.'; end if;
    new.qty := 0;
    return new;
  end if;
  if new.type = 'receive' then
    if new.qty <= 0 then raise exception 'Quantity must be a whole number above zero.'; end if;
  elsif new.type = 'issue' then
    if new.qty >= 0 then raise exception 'Quantity must be a whole number above zero.'; end if;
    if -new.qty > i.on_hand - i.reserved then raise exception 'Only % available (% out on loan).', i.on_hand - i.reserved, i.reserved; end if;
  else
    if new.qty = 0 then raise exception 'The count matches what is already recorded.'; end if;
    if i.on_hand + new.qty < i.reserved then raise exception '% unit(s) are out on loan, so the count cannot be lower.', i.reserved; end if;
    if i.on_hand + new.qty < 0 then raise exception 'Stock cannot go below zero.'; end if;
  end if;
  perform set_config('kme.stock', 'on', true);
  update public.inv_items set on_hand = on_hand + new.qty where id = i.id;
  perform set_config('kme.stock', 'off', true);
  return new;
end
$$;
drop trigger if exists inv_movement_guard on public.inv_movements;
create trigger inv_movement_guard before insert on public.inv_movements for each row execute function public.inv_movement_guard();

create or replace function public.inv_order_guard() returns trigger
language plpgsql as
$$
declare i public.inv_items;
begin
  if tg_op = 'INSERT' then
    new.status := 'Open'; new.created_at := now(); new.received_at := null;
    return new;
  end if;
  new.number := old.number; new.item_id := old.item_id; new.qty := old.qty; new.supplier := old.supplier; new.created_at := old.created_at;
  if new.status = old.status then new.received_at := old.received_at; return new; end if;
  if old.status <> 'Open' then raise exception 'Only open orders can be % .', case new.status when 'Received' then 'received' else 'cancelled' end; end if;
  if new.status = 'Received' then
    new.received_at := now();
    insert into public.inv_movements (item_id, type, qty, note)
      values (old.item_id, 'receive', old.qty, 'Received PO-' || lpad(old.number::text, 4, '0') || ' from ' || old.supplier);
  elsif new.status = 'Cancelled' then
    new.received_at := null;
  else
    raise exception 'Only open orders can be received or cancelled.';
  end if;
  return new;
end
$$;
drop trigger if exists inv_order_guard on public.inv_orders;
create trigger inv_order_guard before insert or update on public.inv_orders for each row execute function public.inv_order_guard();

create or replace function public.inv_loan_guard() returns trigger
language plpgsql as
$$
declare i public.inv_items;
begin
  select * into i from public.inv_items where id = new.item_id for update;
  if not found then raise exception 'Item not found.'; end if;
  if tg_op = 'INSERT' then
    if new.due_on is not null and new.due_on < new.issued_on then raise exception 'The due date cannot be before the issue date.'; end if;
    if i.on_hand - i.reserved < 1 then raise exception 'None available to lend: every unit is already out on loan.'; end if;
    if trim(new.asset_tag) <> '' and exists (select 1 from public.inv_loans where returned_on is null and lower(trim(asset_tag)) = lower(trim(new.asset_tag))) then
      raise exception 'That asset tag is already out on loan.';
    end if;
    new.returned_on := null;
    perform set_config('kme.stock', 'on', true);
    update public.inv_items set reserved = reserved + 1 where id = i.id;
    perform set_config('kme.stock', 'off', true);
    perform set_config('kme.loanmove', 'on', true);
    insert into public.inv_movements (item_id, type, qty, note)
      values (i.id, 'loan', 0, 'Loaned to ' || trim(new.borrower) || case when trim(new.asset_tag) <> '' then ' (' || trim(new.asset_tag) || ')' else '' end);
    perform set_config('kme.loanmove', 'off', true);
    return new;
  end if;
  -- Only returning a loan is allowed.
  if old.returned_on is not null then raise exception 'This loan is already returned.'; end if;
  new.item_id := old.item_id; new.borrower := old.borrower; new.reference := old.reference; new.asset_tag := old.asset_tag; new.issued_on := old.issued_on; new.due_on := old.due_on;
  if new.returned_on is null then return new; end if;
  perform set_config('kme.stock', 'on', true);
  update public.inv_items set reserved = greatest(0, reserved - 1) where id = i.id;
  perform set_config('kme.stock', 'off', true);
  perform set_config('kme.loanmove', 'on', true);
  insert into public.inv_movements (item_id, type, qty, note)
    values (i.id, 'return', 0, 'Returned by ' || trim(old.borrower) || case when trim(old.asset_tag) <> '' then ' (' || trim(old.asset_tag) || ')' else '' end);
  perform set_config('kme.loanmove', 'off', true);
  return new;
end
$$;
drop trigger if exists inv_loan_guard on public.inv_loans;
create trigger inv_loan_guard before insert or update on public.inv_loans for each row execute function public.inv_loan_guard();

-- Adds goods received in KME Procurement to stock, once each. Does nothing until the Procurement tables exist.
create or replace function public.inv_apply_procurement() returns int
language plpgsql security definer set search_path = public as
$$
declare r record; it public.inv_items; n int := 0; fresh boolean;
begin
  if not public.is_staff() then raise exception 'Not allowed.'; end if;
  if to_regclass('public.proc_receipts') is null or to_regclass('public.proc_orders') is null then return 0; end if;
  for r in execute 'select rc.id, rc.sku, rc.qty, o.number from public.proc_receipts rc join public.proc_orders o on o.id = rc.order_id where rc.sku <> '''' order by rc.received_at' loop
    if exists (select 1 from public.inv_applied_receipts where receipt_id = r.id) then continue; end if;
    select * into it from public.inv_items where lower(trim(sku)) = lower(trim(r.sku));
    if not found or r.qty <= 0 then continue; end if; -- unknown SKU: left for later
    insert into public.inv_applied_receipts (receipt_id) values (r.id) on conflict do nothing returning true into fresh;
    if fresh then
      insert into public.inv_movements (item_id, type, qty, note) values (it.id, 'receive', r.qty, 'Received PO-' || lpad(r.number::text, 4, '0') || ' (Procurement)');
      n := n + 1;
    end if;
    fresh := null;
  end loop;
  return n;
end
$$;
grant execute on function public.inv_apply_procurement() to authenticated;

do $$
declare t text;
begin
  foreach t in array array['inv_items', 'inv_movements', 'inv_orders', 'inv_loans'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "staff read" on public.%I', t);
    execute format('create policy "staff read" on public.%I for select to authenticated using (public.is_staff())', t);
    execute format('drop policy if exists "staff add" on public.%I', t);
    execute format('create policy "staff add" on public.%I for insert to authenticated with check (public.is_staff())', t);
  end loop;
  foreach t in array array['inv_items', 'inv_orders', 'inv_loans'] loop
    execute format('drop policy if exists "staff edit" on public.%I', t);
    execute format('create policy "staff edit" on public.%I for update to authenticated using (public.is_staff()) with check (public.is_staff())', t);
  end loop;
end $$;
alter table public.inv_applied_receipts enable row level security;
drop policy if exists "staff delete items" on public.inv_items;
create policy "staff delete items" on public.inv_items for delete to authenticated using (public.is_staff());
grant select, insert, update, delete on public.inv_items to authenticated;
grant select, insert on public.inv_movements to authenticated;
grant select, insert, update on public.inv_orders, public.inv_loans to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.inv_items, public.inv_movements, public.inv_orders, public.inv_loans;
  end if;
exception when duplicate_object then null;
end $$;
