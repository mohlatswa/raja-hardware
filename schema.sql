-- ============================================================
--  Raja Hardware — deposit & material tracking system
--  Run in a NEW dedicated Supabase project: SQL Editor -> New query -> Run
--  Auth model: custom session-token auth (NOT Supabase Auth). Every read/write
--  goes through a SECURITY DEFINER RPC; anon/authenticated have NO direct
--  grants on any table. Safe to re-run (drops policies/functions first).
-- ============================================================

create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- TABLES
-- ------------------------------------------------------------

create table if not exists public.rh_branches (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  code        text unique not null,
  address     text,
  phone       text,
  is_active   boolean default true,
  created_at  timestamptz default now()
);

create table if not exists public.rh_admin_users (
  id               uuid primary key default gen_random_uuid(),
  username         text unique not null,
  password_hash    text not null,
  full_name        text not null,
  role             text not null check (role in ('owner','staff')),
  branch_id        uuid references public.rh_branches(id),
  session_token    text,
  session_expires  timestamptz,
  is_active        boolean default true,
  created_at       timestamptz default now(),
  check (role = 'owner' or branch_id is not null)
);

create sequence if not exists public.rh_customer_account_seq start 1;

create table if not exists public.rh_customers (
  id                    uuid primary key default gen_random_uuid(),
  account_number        text unique not null default ('RH-' || lpad(nextval('public.rh_customer_account_seq')::text, 6, '0')),
  first_name            text not null,
  last_name             text not null,
  full_name             text generated always as (trim(first_name || ' ' || last_name)) stored,
  id_number             text,
  address               text,
  phone                 text unique not null,
  pin_hash              text not null,
  balance               numeric(12,2) not null default 0,
  low_balance_threshold numeric(12,2) not null default 100,
  session_token         text,
  session_expires       timestamptz,
  is_active             boolean default true,
  created_by            uuid references public.rh_admin_users(id),
  created_at            timestamptz default now()
);

-- ------------------------------------------------------------
-- MIGRATION — upgrades an already-provisioned rh_customers (pre-KYC-fields)
-- to the shape above. No-ops on a fresh install (columns already correct).
-- ------------------------------------------------------------
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'rh_customers' and column_name = 'first_name') then
    alter table public.rh_customers add column first_name text;
    alter table public.rh_customers add column last_name text;
    update public.rh_customers set
      first_name = nullif(split_part(full_name, ' ', 1), ''),
      last_name = nullif(trim(substring(full_name from length(split_part(full_name, ' ', 1)) + 1)), '')
    where first_name is null;
    update public.rh_customers set first_name = coalesce(first_name, 'Unknown') where first_name is null;
    update public.rh_customers set last_name = coalesce(last_name, '-') where last_name is null;
    alter table public.rh_customers alter column first_name set not null;
    alter table public.rh_customers alter column last_name set not null;
    alter table public.rh_customers drop column full_name;
    alter table public.rh_customers add column full_name text generated always as (trim(first_name || ' ' || last_name)) stored;
  end if;
end $$;
alter table public.rh_customers add column if not exists id_number text;
alter table public.rh_customers add column if not exists address text;

create table if not exists public.rh_transactions (
  id            bigint generated always as identity primary key,
  customer_id   uuid not null references public.rh_customers(id),
  branch_id     uuid references public.rh_branches(id),
  type          text not null check (type in ('deposit','withdrawal','material_issue','adjustment')),
  amount        numeric(12,2) not null,
  balance_after numeric(12,2) not null,
  description   text,
  reference     text,
  created_by    uuid references public.rh_admin_users(id),
  created_at    timestamptz default now()
);
create index if not exists rh_transactions_customer_idx on public.rh_transactions(customer_id, created_at desc);
create index if not exists rh_transactions_branch_idx   on public.rh_transactions(branch_id, created_at desc);

create table if not exists public.rh_deposit_requests (
  id            bigint generated always as identity primary key,
  customer_id   uuid not null references public.rh_customers(id),
  branch_id     uuid references public.rh_branches(id),
  amount        numeric(12,2) not null check (amount > 0),
  note          text,
  status        text not null default 'pending' check (status in ('pending','approved','rejected')),
  requested_at  timestamptz default now(),
  reviewed_by   uuid references public.rh_admin_users(id),
  reviewed_at   timestamptz
);
create index if not exists rh_deposit_requests_status_idx on public.rh_deposit_requests(status, requested_at);
create index if not exists rh_deposit_requests_customer_idx on public.rh_deposit_requests(customer_id, requested_at desc);

create table if not exists public.rh_materials (
  id                  uuid primary key default gen_random_uuid(),
  branch_id           uuid not null references public.rh_branches(id),
  sku                 text not null,
  name                text not null,
  unit                text not null default 'each',
  quantity_on_hand    numeric(12,2) not null default 0,
  unit_cost           numeric(12,2) not null default 0,
  low_stock_threshold numeric(12,2) not null default 0,
  category            text,
  is_active           boolean default true,
  created_at          timestamptz default now(),
  unique (branch_id, sku)
);
create index if not exists rh_materials_branch_idx on public.rh_materials(branch_id, name);
create index if not exists rh_materials_low_stock_idx on public.rh_materials(branch_id) where quantity_on_hand <= low_stock_threshold;

create table if not exists public.rh_material_movements (
  id               bigint generated always as identity primary key,
  material_id      uuid not null references public.rh_materials(id),
  branch_id        uuid not null references public.rh_branches(id),
  type             text not null check (type in ('in','out','adjustment')),
  quantity         numeric(12,2) not null,
  related_order_id bigint,
  note             text,
  created_by       uuid references public.rh_admin_users(id),
  created_at       timestamptz default now()
);
create index if not exists rh_material_movements_material_idx on public.rh_material_movements(material_id, created_at desc);

create table if not exists public.rh_orders (
  id           bigint generated always as identity primary key,
  customer_id  uuid not null references public.rh_customers(id),
  branch_id    uuid not null references public.rh_branches(id),
  status       text not null default 'open' check (status in ('open','fulfilled','cancelled')),
  description  text,
  total_cost   numeric(12,2) not null default 0,
  created_by   uuid references public.rh_admin_users(id),
  created_at   timestamptz default now(),
  fulfilled_at timestamptz
);
create index if not exists rh_orders_customer_idx on public.rh_orders(customer_id, created_at desc);
create index if not exists rh_orders_branch_status_idx on public.rh_orders(branch_id, status);

create table if not exists public.rh_order_materials (
  id                  bigint generated always as identity primary key,
  order_id            bigint not null references public.rh_orders(id),
  material_id         uuid not null references public.rh_materials(id),
  quantity            numeric(12,2) not null,
  unit_cost_snapshot  numeric(12,2) not null,
  created_at          timestamptz default now()
);
create index if not exists rh_order_materials_order_idx on public.rh_order_materials(order_id);

do $$
begin
  alter table public.rh_material_movements
    add constraint rh_material_movements_order_fk foreign key (related_order_id) references public.rh_orders(id);
exception when duplicate_object then null;
end $$;

create table if not exists public.rh_notifications (
  id           bigint generated always as identity primary key,
  customer_id  uuid not null references public.rh_customers(id),
  type         text not null check (type in ('balance_change','material_issued','low_balance','deposit_approved','deposit_rejected')),
  message      text not null,
  read_at      timestamptz,
  created_at   timestamptz default now()
);
create index if not exists rh_notifications_customer_idx on public.rh_notifications(customer_id, created_at desc);

-- ------------------------------------------------------------
-- ROW LEVEL SECURITY — enable, no policies = no direct access for anyone.
-- All access goes through SECURITY DEFINER RPCs below.
-- ------------------------------------------------------------
alter table public.rh_branches          enable row level security;
alter table public.rh_admin_users       enable row level security;
alter table public.rh_customers         enable row level security;
alter table public.rh_transactions      enable row level security;
alter table public.rh_deposit_requests  enable row level security;
alter table public.rh_materials         enable row level security;
alter table public.rh_material_movements enable row level security;
alter table public.rh_orders            enable row level security;
alter table public.rh_order_materials   enable row level security;
alter table public.rh_notifications     enable row level security;

revoke all on public.rh_branches, public.rh_admin_users, public.rh_customers,
  public.rh_transactions, public.rh_deposit_requests, public.rh_materials,
  public.rh_material_movements, public.rh_orders, public.rh_order_materials,
  public.rh_notifications
from anon, authenticated;

-- ------------------------------------------------------------
-- SESSION HELPERS (internal — not granted to anon/authenticated;
-- SECURITY DEFINER RPCs below run as the table owner so they can call these)
-- ------------------------------------------------------------
create or replace function public._rh_admin(p_actor_id uuid, p_token text)
returns public.rh_admin_users
language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users;
begin
  select * into a from public.rh_admin_users
   where id = p_actor_id and session_token = p_token and is_active
     and session_expires > now();
  if a.id is null then
    raise exception 'unauthorized' using errcode = '28000';
  end if;
  return a;
end $$;
revoke all on function public._rh_admin(uuid, text) from public, anon, authenticated;

create or replace function public._rh_admin_branch_ok(p_actor public.rh_admin_users, p_branch_id uuid)
returns boolean language sql immutable as $$
  select p_actor.role = 'owner' or p_actor.branch_id = p_branch_id;
$$;

create or replace function public._rh_customer(p_customer_id uuid, p_token text)
returns public.rh_customers
language plpgsql security definer set search_path = public, extensions as $$
declare c public.rh_customers;
begin
  select * into c from public.rh_customers
   where id = p_customer_id and session_token = p_token and is_active
     and session_expires > now();
  if c.id is null then
    raise exception 'unauthorized' using errcode = '28000';
  end if;
  return c;
end $$;
revoke all on function public._rh_customer(uuid, text) from public, anon, authenticated;

-- Applies a signed ledger entry to a customer's balance (locks the row),
-- inserts the transaction + balance_change notification, and a low_balance
-- notification if the debit crosses the customer's threshold. Internal only.
create or replace function public._rh_apply_transaction(
  p_customer_id uuid, p_branch_id uuid, p_type text, p_amount numeric,
  p_description text, p_reference text, p_created_by uuid,
  p_allow_negative boolean default false
) returns numeric
language plpgsql security definer set search_path = public, extensions as $$
declare c public.rh_customers; new_balance numeric(12,2);
begin
  select * into c from public.rh_customers where id = p_customer_id for update;
  if c.id is null then raise exception 'customer_not_found'; end if;
  new_balance := c.balance + p_amount;
  if new_balance < 0 and not p_allow_negative then
    raise exception 'insufficient_balance';
  end if;
  update public.rh_customers set balance = new_balance where id = p_customer_id;
  insert into public.rh_transactions(customer_id, branch_id, type, amount, balance_after, description, reference, created_by)
  values (p_customer_id, p_branch_id, p_type, p_amount, new_balance, p_description, p_reference, p_created_by);
  insert into public.rh_notifications(customer_id, type, message)
  values (p_customer_id, 'balance_change',
    case when p_amount >= 0 then format('Balance increased by R%s. New balance R%s.', p_amount, new_balance)
         else format('Balance decreased by R%s. New balance R%s.', abs(p_amount), new_balance) end);
  if p_amount < 0 and new_balance < c.low_balance_threshold then
    insert into public.rh_notifications(customer_id, type, message)
    values (p_customer_id, 'low_balance', format('Your balance (R%s) is below your low-balance threshold (R%s).', new_balance, c.low_balance_threshold));
  end if;
  return new_balance;
end $$;
revoke all on function public._rh_apply_transaction(uuid, uuid, text, numeric, text, text, uuid, boolean) from public, anon, authenticated;

-- ------------------------------------------------------------
-- AUTH RPCs
-- ------------------------------------------------------------
create or replace function public.admin_login(p_username text, p_password text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; tok text;
begin
  select * into a from public.rh_admin_users where username = p_username and is_active;
  if a.id is null or a.password_hash <> crypt(p_password, a.password_hash) then
    return null;
  end if;
  tok := encode(gen_random_bytes(24), 'hex');
  update public.rh_admin_users set session_token = tok, session_expires = now() + interval '14 days'
   where id = a.id;
  return jsonb_build_object('id', a.id, 'username', a.username, 'full_name', a.full_name,
    'role', a.role, 'branch_id', a.branch_id, 'session_token', tok,
    'session_expires', now() + interval '14 days');
end $$;
revoke all on function public.admin_login(text, text) from public;
grant execute on function public.admin_login(text, text) to anon, authenticated;

create or replace function public.restore_admin_session(p_actor_id uuid, p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users;
begin
  a := public._rh_admin(p_actor_id, p_token);
  update public.rh_admin_users set session_expires = now() + interval '14 days' where id = a.id;
  return jsonb_build_object('id', a.id, 'username', a.username, 'full_name', a.full_name,
    'role', a.role, 'branch_id', a.branch_id, 'session_token', a.session_token);
exception when others then return null;
end $$;
revoke all on function public.restore_admin_session(uuid, text) from public;
grant execute on function public.restore_admin_session(uuid, text) to anon, authenticated;

create or replace function public.admin_logout(p_actor_id uuid, p_token text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  update public.rh_admin_users set session_token = null, session_expires = null
   where id = p_actor_id and session_token = p_token;
end $$;
revoke all on function public.admin_logout(uuid, text) from public;
grant execute on function public.admin_logout(uuid, text) to anon, authenticated;

create or replace function public.customer_login(p_identifier text, p_pin text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare c public.rh_customers; tok text;
begin
  select * into c from public.rh_customers
   where (account_number = p_identifier or phone = p_identifier) and is_active;
  if c.id is null or c.pin_hash <> crypt(p_pin, c.pin_hash) then
    return null;
  end if;
  tok := encode(gen_random_bytes(24), 'hex');
  update public.rh_customers set session_token = tok, session_expires = now() + interval '90 days'
   where id = c.id;
  return jsonb_build_object('id', c.id, 'account_number', c.account_number, 'full_name', c.full_name,
    'phone', c.phone, 'balance', c.balance, 'session_token', tok,
    'session_expires', now() + interval '90 days');
end $$;
revoke all on function public.customer_login(text, text) from public;
grant execute on function public.customer_login(text, text) to anon, authenticated;

create or replace function public.restore_customer_session(p_customer_id uuid, p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare c public.rh_customers;
begin
  c := public._rh_customer(p_customer_id, p_token);
  update public.rh_customers set session_expires = now() + interval '90 days' where id = c.id;
  return jsonb_build_object('id', c.id, 'account_number', c.account_number, 'full_name', c.full_name,
    'phone', c.phone, 'balance', c.balance, 'session_token', c.session_token);
exception when others then return null;
end $$;
revoke all on function public.restore_customer_session(uuid, text) from public;
grant execute on function public.restore_customer_session(uuid, text) to anon, authenticated;

create or replace function public.customer_logout(p_customer_id uuid, p_token text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  update public.rh_customers set session_token = null, session_expires = null
   where id = p_customer_id and session_token = p_token;
end $$;
revoke all on function public.customer_logout(uuid, text) from public;
grant execute on function public.customer_logout(uuid, text) to anon, authenticated;

-- ------------------------------------------------------------
-- CUSTOMER-FACING RPCs
-- ------------------------------------------------------------
create or replace function public.customer_my_profile(p_customer_id uuid, p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare c public.rh_customers;
begin
  c := public._rh_customer(p_customer_id, p_token);
  return jsonb_build_object('id', c.id, 'account_number', c.account_number, 'full_name', c.full_name,
    'phone', c.phone, 'balance', c.balance, 'low_balance_threshold', c.low_balance_threshold);
end $$;
grant execute on function public.customer_my_profile(uuid, text) to anon, authenticated;

create or replace function public.customer_my_transactions(
  p_customer_id uuid, p_token text, p_type text default null,
  p_from timestamptz default null, p_to timestamptz default null,
  p_limit int default 50, p_offset int default 0
) returns setof jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public._rh_customer(p_customer_id, p_token);
  return query
    select jsonb_build_object('id', t.id, 'type', t.type, 'amount', t.amount,
      'balance_after', t.balance_after, 'description', t.description,
      'branch_name', b.name, 'created_at', t.created_at)
    from public.rh_transactions t left join public.rh_branches b on b.id = t.branch_id
    where t.customer_id = p_customer_id
      and (p_type is null or t.type = p_type)
      and (p_from is null or t.created_at >= p_from)
      and (p_to is null or t.created_at <= p_to)
    order by t.created_at desc, t.id desc
    limit greatest(p_limit, 0) offset greatest(p_offset, 0);
end $$;
grant execute on function public.customer_my_transactions(uuid, text, text, timestamptz, timestamptz, int, int) to anon, authenticated;

create or replace function public.customer_request_deposit(
  p_customer_id uuid, p_token text, p_amount numeric, p_note text default null, p_branch_id uuid default null
) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare req_id bigint;
begin
  perform public._rh_customer(p_customer_id, p_token);
  if p_amount <= 0 then raise exception 'invalid_amount'; end if;
  insert into public.rh_deposit_requests(customer_id, branch_id, amount, note)
  values (p_customer_id, p_branch_id, p_amount, p_note) returning id into req_id;
  return jsonb_build_object('id', req_id, 'status', 'pending');
end $$;
grant execute on function public.customer_request_deposit(uuid, text, numeric, text, uuid) to anon, authenticated;

create or replace function public.customer_my_deposit_requests(p_customer_id uuid, p_token text)
returns setof jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public._rh_customer(p_customer_id, p_token);
  return query
    select jsonb_build_object('id', r.id, 'amount', r.amount, 'note', r.note, 'status', r.status,
      'requested_at', r.requested_at, 'reviewed_at', r.reviewed_at)
    from public.rh_deposit_requests r
    where r.customer_id = p_customer_id
    order by r.requested_at desc;
end $$;
grant execute on function public.customer_my_deposit_requests(uuid, text) to anon, authenticated;

create or replace function public.customer_my_orders(p_customer_id uuid, p_token text)
returns setof jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public._rh_customer(p_customer_id, p_token);
  return query
    select jsonb_build_object('id', o.id, 'status', o.status, 'description', o.description,
      'total_cost', o.total_cost, 'branch_name', b.name, 'created_at', o.created_at,
      'fulfilled_at', o.fulfilled_at,
      'materials', (select coalesce(jsonb_agg(jsonb_build_object(
          'material_name', m.name, 'quantity', om.quantity, 'unit_cost', om.unit_cost_snapshot)), '[]'::jsonb)
        from public.rh_order_materials om join public.rh_materials m on m.id = om.material_id
        where om.order_id = o.id))
    from public.rh_orders o join public.rh_branches b on b.id = o.branch_id
    where o.customer_id = p_customer_id
    order by o.created_at desc;
end $$;
grant execute on function public.customer_my_orders(uuid, text) to anon, authenticated;

create or replace function public.customer_my_notifications(p_customer_id uuid, p_token text, p_unread_only boolean default false)
returns setof jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public._rh_customer(p_customer_id, p_token);
  return query
    select jsonb_build_object('id', n.id, 'type', n.type, 'message', n.message,
      'read_at', n.read_at, 'created_at', n.created_at)
    from public.rh_notifications n
    where n.customer_id = p_customer_id and (not p_unread_only or n.read_at is null)
    order by n.created_at desc limit 100;
end $$;
grant execute on function public.customer_my_notifications(uuid, text, boolean) to anon, authenticated;

create or replace function public.customer_mark_notification_read(p_customer_id uuid, p_token text, p_notification_id bigint)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public._rh_customer(p_customer_id, p_token);
  update public.rh_notifications set read_at = now()
   where id = p_notification_id and customer_id = p_customer_id and read_at is null;
end $$;
grant execute on function public.customer_mark_notification_read(uuid, text, bigint) to anon, authenticated;

-- ------------------------------------------------------------
-- ADMIN-FACING RPCs
-- ------------------------------------------------------------
create or replace function public.admin_list_branches(p_actor_id uuid, p_token text)
returns setof jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users;
begin
  a := public._rh_admin(p_actor_id, p_token);
  return query
    select jsonb_build_object('id', id, 'name', name, 'code', code, 'address', address,
      'phone', phone, 'is_active', is_active)
    from public.rh_branches
    where a.role = 'owner' or id = a.branch_id
    order by name;
end $$;
grant execute on function public.admin_list_branches(uuid, text) to anon, authenticated;

create or replace function public.admin_create_branch(p_actor_id uuid, p_token text, p_name text, p_code text, p_address text default null, p_phone text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; b_id uuid;
begin
  a := public._rh_admin(p_actor_id, p_token);
  if a.role <> 'owner' then raise exception 'forbidden'; end if;
  insert into public.rh_branches(name, code, address, phone) values (p_name, p_code, p_address, p_phone)
  returning id into b_id;
  return jsonb_build_object('id', b_id);
end $$;
grant execute on function public.admin_create_branch(uuid, text, text, text, text, text) to anon, authenticated;

create or replace function public.admin_update_branch(p_actor_id uuid, p_token text, p_branch_id uuid, p_name text, p_address text, p_phone text, p_is_active boolean)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users;
begin
  a := public._rh_admin(p_actor_id, p_token);
  if a.role <> 'owner' then raise exception 'forbidden'; end if;
  update public.rh_branches set name = p_name, address = p_address, phone = p_phone, is_active = p_is_active
   where id = p_branch_id;
end $$;
grant execute on function public.admin_update_branch(uuid, text, uuid, text, text, text, boolean) to anon, authenticated;

create or replace function public.admin_create_staff(p_actor_id uuid, p_token text, p_username text, p_password text, p_full_name text, p_branch_id uuid, p_role text default 'staff')
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; new_id uuid;
begin
  a := public._rh_admin(p_actor_id, p_token);
  if a.role <> 'owner' then raise exception 'forbidden'; end if;
  insert into public.rh_admin_users(username, password_hash, full_name, role, branch_id)
  values (p_username, crypt(p_password, gen_salt('bf')), p_full_name, p_role,
    case when p_role = 'owner' then null else p_branch_id end)
  returning id into new_id;
  return jsonb_build_object('id', new_id);
end $$;
grant execute on function public.admin_create_staff(uuid, text, text, text, text, uuid, text) to anon, authenticated;

create or replace function public.admin_dashboard_summary(p_actor_id uuid, p_token text, p_branch_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; b uuid; result jsonb;
begin
  a := public._rh_admin(p_actor_id, p_token);
  b := coalesce(p_branch_id, a.branch_id);
  if b is not null and not public._rh_admin_branch_ok(a, b) then raise exception 'forbidden'; end if;
  select jsonb_build_object(
    'total_customer_balance', (select coalesce(sum(balance),0) from public.rh_customers where is_active),
    'today_deposits', (select coalesce(sum(amount),0) from public.rh_transactions
       where type = 'deposit' and created_at >= current_date and (b is null or branch_id = b)),
    'pending_deposit_requests', (select count(*) from public.rh_deposit_requests r
       where r.status = 'pending' and (b is null or r.branch_id = b)),
    'open_orders', (select count(*) from public.rh_orders where status = 'open' and (b is null or branch_id = b)),
    'low_stock_count', (select count(*) from public.rh_materials
       where is_active and quantity_on_hand <= low_stock_threshold and (b is null or branch_id = b))
  ) into result;
  return result;
end $$;
grant execute on function public.admin_dashboard_summary(uuid, text, uuid) to anon, authenticated;

create or replace function public.admin_list_customers(p_actor_id uuid, p_token text, p_search text default null, p_limit int default 50, p_offset int default 0)
returns setof jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public._rh_admin(p_actor_id, p_token);
  return query
    select jsonb_build_object('id', id, 'account_number', account_number, 'full_name', full_name,
      'phone', phone, 'balance', balance, 'is_active', is_active)
    from public.rh_customers
    where p_search is null or full_name ilike '%'||p_search||'%' or phone ilike '%'||p_search||'%'
       or account_number ilike '%'||p_search||'%' or id_number ilike '%'||p_search||'%'
    order by full_name
    limit greatest(p_limit,0) offset greatest(p_offset,0);
end $$;
grant execute on function public.admin_list_customers(uuid, text, text, int, int) to anon, authenticated;

create or replace function public.admin_customer_detail(p_actor_id uuid, p_token text, p_customer_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare c public.rh_customers;
begin
  perform public._rh_admin(p_actor_id, p_token);
  select * into c from public.rh_customers where id = p_customer_id;
  if c.id is null then raise exception 'not_found'; end if;
  return jsonb_build_object('id', c.id, 'account_number', c.account_number, 'full_name', c.full_name,
    'first_name', c.first_name, 'last_name', c.last_name, 'id_number', c.id_number, 'address', c.address,
    'phone', c.phone, 'balance', c.balance, 'low_balance_threshold', c.low_balance_threshold,
    'is_active', c.is_active, 'created_at', c.created_at);
end $$;
grant execute on function public.admin_customer_detail(uuid, text, uuid) to anon, authenticated;

create or replace function public.admin_create_customer(p_actor_id uuid, p_token text, p_first_name text, p_last_name text, p_phone text, p_initial_pin text, p_id_number text default null, p_address text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; new_id uuid; acct text;
begin
  a := public._rh_admin(p_actor_id, p_token);
  insert into public.rh_customers(first_name, last_name, phone, pin_hash, id_number, address, created_by)
  values (p_first_name, p_last_name, p_phone, crypt(p_initial_pin, gen_salt('bf')), p_id_number, p_address, a.id)
  returning id, account_number into new_id, acct;
  return jsonb_build_object('id', new_id, 'account_number', acct);
end $$;
grant execute on function public.admin_create_customer(uuid, text, text, text, text, text, text, text) to anon, authenticated;

create or replace function public.admin_update_customer(p_actor_id uuid, p_token text, p_customer_id uuid, p_first_name text, p_last_name text, p_phone text, p_id_number text default null, p_address text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public._rh_admin(p_actor_id, p_token);
  update public.rh_customers set first_name = p_first_name, last_name = p_last_name, phone = p_phone,
    id_number = p_id_number, address = p_address
   where id = p_customer_id;
end $$;
grant execute on function public.admin_update_customer(uuid, text, uuid, text, text, text, text, text) to anon, authenticated;

create or replace function public.admin_reset_customer_pin(p_actor_id uuid, p_token text, p_customer_id uuid, p_new_pin text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public._rh_admin(p_actor_id, p_token);
  update public.rh_customers set pin_hash = crypt(p_new_pin, gen_salt('bf')), session_token = null, session_expires = null
   where id = p_customer_id;
end $$;
grant execute on function public.admin_reset_customer_pin(uuid, text, uuid, text) to anon, authenticated;

create or replace function public.admin_set_customer_active(p_actor_id uuid, p_token text, p_customer_id uuid, p_is_active boolean)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public._rh_admin(p_actor_id, p_token);
  update public.rh_customers set is_active = p_is_active where id = p_customer_id;
end $$;
grant execute on function public.admin_set_customer_active(uuid, text, uuid, boolean) to anon, authenticated;

create or replace function public.admin_record_deposit(p_actor_id uuid, p_token text, p_customer_id uuid, p_branch_id uuid, p_amount numeric, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; nb numeric;
begin
  a := public._rh_admin(p_actor_id, p_token);
  if not public._rh_admin_branch_ok(a, p_branch_id) then raise exception 'forbidden'; end if;
  if p_amount <= 0 then raise exception 'invalid_amount'; end if;
  nb := public._rh_apply_transaction(p_customer_id, p_branch_id, 'deposit', p_amount, p_note, null, a.id);
  return jsonb_build_object('balance', nb);
end $$;
grant execute on function public.admin_record_deposit(uuid, text, uuid, uuid, numeric, text) to anon, authenticated;

create or replace function public.admin_record_withdrawal(p_actor_id uuid, p_token text, p_customer_id uuid, p_branch_id uuid, p_amount numeric, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; nb numeric;
begin
  a := public._rh_admin(p_actor_id, p_token);
  if not public._rh_admin_branch_ok(a, p_branch_id) then raise exception 'forbidden'; end if;
  if p_amount <= 0 then raise exception 'invalid_amount'; end if;
  nb := public._rh_apply_transaction(p_customer_id, p_branch_id, 'withdrawal', -p_amount, p_note, null, a.id);
  return jsonb_build_object('balance', nb);
end $$;
grant execute on function public.admin_record_withdrawal(uuid, text, uuid, uuid, numeric, text) to anon, authenticated;

create or replace function public.admin_adjust_balance(p_actor_id uuid, p_token text, p_customer_id uuid, p_branch_id uuid, p_amount numeric, p_note text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; nb numeric;
begin
  a := public._rh_admin(p_actor_id, p_token);
  if a.role <> 'owner' then raise exception 'forbidden'; end if;
  nb := public._rh_apply_transaction(p_customer_id, p_branch_id, 'adjustment', p_amount, p_note, null, a.id, true);
  return jsonb_build_object('balance', nb);
end $$;
grant execute on function public.admin_adjust_balance(uuid, text, uuid, uuid, numeric, text) to anon, authenticated;

create or replace function public.admin_list_deposit_requests(p_actor_id uuid, p_token text, p_status text default 'pending')
returns setof jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users;
begin
  a := public._rh_admin(p_actor_id, p_token);
  return query
    select jsonb_build_object('id', r.id, 'customer_id', r.customer_id, 'customer_name', c.full_name,
      'account_number', c.account_number, 'amount', r.amount, 'note', r.note, 'status', r.status,
      'branch_id', r.branch_id, 'requested_at', r.requested_at)
    from public.rh_deposit_requests r join public.rh_customers c on c.id = r.customer_id
    where (p_status is null or r.status = p_status)
      and (a.role = 'owner' or r.branch_id is null or r.branch_id = a.branch_id)
    order by r.requested_at asc;
end $$;
grant execute on function public.admin_list_deposit_requests(uuid, text, text) to anon, authenticated;

create or replace function public.admin_review_deposit_request(p_actor_id uuid, p_token text, p_request_id bigint, p_approve boolean, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; r public.rh_deposit_requests; nb numeric; br uuid;
begin
  a := public._rh_admin(p_actor_id, p_token);
  select * into r from public.rh_deposit_requests where id = p_request_id for update;
  if r.id is null then raise exception 'not_found'; end if;
  if r.status <> 'pending' then raise exception 'already_reviewed'; end if;
  br := coalesce(r.branch_id, a.branch_id);
  if not public._rh_admin_branch_ok(a, br) then raise exception 'forbidden'; end if;
  if p_approve then
    nb := public._rh_apply_transaction(r.customer_id, br, 'deposit', r.amount,
      coalesce(p_note, 'Deposit request approved'), 'deposit_request:'||r.id, a.id);
    insert into public.rh_notifications(customer_id, type, message)
    values (r.customer_id, 'deposit_approved', format('Your deposit request of R%s was approved.', r.amount));
    update public.rh_deposit_requests set status = 'approved', reviewed_by = a.id, reviewed_at = now() where id = p_request_id;
  else
    insert into public.rh_notifications(customer_id, type, message)
    values (r.customer_id, 'deposit_rejected', format('Your deposit request of R%s was rejected.%s', r.amount,
      case when p_note is not null then ' Note: '||p_note else '' end));
    update public.rh_deposit_requests set status = 'rejected', reviewed_by = a.id, reviewed_at = now() where id = p_request_id;
  end if;
  return jsonb_build_object('status', case when p_approve then 'approved' else 'rejected' end);
end $$;
grant execute on function public.admin_review_deposit_request(uuid, text, bigint, boolean, text) to anon, authenticated;

create or replace function public.admin_list_materials(p_actor_id uuid, p_token text, p_branch_id uuid, p_search text default null, p_low_stock_only boolean default false)
returns setof jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users;
begin
  a := public._rh_admin(p_actor_id, p_token);
  if not public._rh_admin_branch_ok(a, p_branch_id) then raise exception 'forbidden'; end if;
  return query
    select jsonb_build_object('id', id, 'sku', sku, 'name', name, 'unit', unit,
      'quantity_on_hand', quantity_on_hand, 'unit_cost', unit_cost,
      'low_stock_threshold', low_stock_threshold, 'category', category, 'is_active', is_active)
    from public.rh_materials
    where branch_id = p_branch_id
      and (p_search is null or name ilike '%'||p_search||'%' or sku ilike '%'||p_search||'%')
      and (not p_low_stock_only or quantity_on_hand <= low_stock_threshold)
    order by name;
end $$;
grant execute on function public.admin_list_materials(uuid, text, uuid, text, boolean) to anon, authenticated;

create or replace function public.admin_create_material(p_actor_id uuid, p_token text, p_branch_id uuid, p_sku text, p_name text, p_unit text, p_unit_cost numeric, p_low_stock_threshold numeric, p_category text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; new_id uuid;
begin
  a := public._rh_admin(p_actor_id, p_token);
  if not public._rh_admin_branch_ok(a, p_branch_id) then raise exception 'forbidden'; end if;
  insert into public.rh_materials(branch_id, sku, name, unit, unit_cost, low_stock_threshold, category)
  values (p_branch_id, p_sku, p_name, p_unit, p_unit_cost, p_low_stock_threshold, p_category)
  returning id into new_id;
  return jsonb_build_object('id', new_id);
end $$;
grant execute on function public.admin_create_material(uuid, text, uuid, text, text, text, numeric, numeric, text) to anon, authenticated;

create or replace function public.admin_update_material(p_actor_id uuid, p_token text, p_material_id uuid, p_name text, p_unit text, p_unit_cost numeric, p_low_stock_threshold numeric, p_category text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; m public.rh_materials;
begin
  a := public._rh_admin(p_actor_id, p_token);
  select * into m from public.rh_materials where id = p_material_id;
  if m.id is null then raise exception 'not_found'; end if;
  if not public._rh_admin_branch_ok(a, m.branch_id) then raise exception 'forbidden'; end if;
  update public.rh_materials set name = p_name, unit = p_unit, unit_cost = p_unit_cost,
    low_stock_threshold = p_low_stock_threshold, category = p_category where id = p_material_id;
end $$;
grant execute on function public.admin_update_material(uuid, text, uuid, text, text, numeric, numeric, text) to anon, authenticated;

create or replace function public.admin_set_material_active(p_actor_id uuid, p_token text, p_material_id uuid, p_is_active boolean)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; m public.rh_materials;
begin
  a := public._rh_admin(p_actor_id, p_token);
  select * into m from public.rh_materials where id = p_material_id;
  if m.id is null then raise exception 'not_found'; end if;
  if not public._rh_admin_branch_ok(a, m.branch_id) then raise exception 'forbidden'; end if;
  update public.rh_materials set is_active = p_is_active where id = p_material_id;
end $$;
grant execute on function public.admin_set_material_active(uuid, text, uuid, boolean) to anon, authenticated;

create or replace function public.admin_stock_adjust(p_actor_id uuid, p_token text, p_material_id uuid, p_type text, p_quantity numeric, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; m public.rh_materials; delta numeric; new_qty numeric;
begin
  a := public._rh_admin(p_actor_id, p_token);
  select * into m from public.rh_materials where id = p_material_id for update;
  if m.id is null then raise exception 'not_found'; end if;
  if not public._rh_admin_branch_ok(a, m.branch_id) then raise exception 'forbidden'; end if;
  if p_type not in ('in','out','adjustment') then raise exception 'invalid_type'; end if;
  delta := case when p_type = 'out' then -abs(p_quantity) when p_type = 'in' then abs(p_quantity) else p_quantity end;
  new_qty := m.quantity_on_hand + delta;
  if new_qty < 0 then raise exception 'insufficient_stock'; end if;
  update public.rh_materials set quantity_on_hand = new_qty where id = p_material_id;
  insert into public.rh_material_movements(material_id, branch_id, type, quantity, note, created_by)
  values (p_material_id, m.branch_id, p_type, delta, p_note, a.id);
  return jsonb_build_object('quantity_on_hand', new_qty);
end $$;
grant execute on function public.admin_stock_adjust(uuid, text, uuid, text, numeric, text) to anon, authenticated;

create or replace function public.admin_list_material_movements(p_actor_id uuid, p_token text, p_material_id uuid, p_limit int default 50, p_offset int default 0)
returns setof jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; m public.rh_materials;
begin
  a := public._rh_admin(p_actor_id, p_token);
  select * into m from public.rh_materials where id = p_material_id;
  if m.id is null then raise exception 'not_found'; end if;
  if not public._rh_admin_branch_ok(a, m.branch_id) then raise exception 'forbidden'; end if;
  return query
    select jsonb_build_object('id', id, 'type', type, 'quantity', quantity, 'note', note,
      'related_order_id', related_order_id, 'created_at', created_at)
    from public.rh_material_movements
    where material_id = p_material_id
    order by created_at desc limit greatest(p_limit,0) offset greatest(p_offset,0);
end $$;
grant execute on function public.admin_list_material_movements(uuid, text, uuid, int, int) to anon, authenticated;

create or replace function public.admin_create_order(p_actor_id uuid, p_token text, p_customer_id uuid, p_branch_id uuid, p_description text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; new_id bigint;
begin
  a := public._rh_admin(p_actor_id, p_token);
  if not public._rh_admin_branch_ok(a, p_branch_id) then raise exception 'forbidden'; end if;
  insert into public.rh_orders(customer_id, branch_id, description, created_by)
  values (p_customer_id, p_branch_id, p_description, a.id) returning id into new_id;
  return jsonb_build_object('id', new_id);
end $$;
grant execute on function public.admin_create_order(uuid, text, uuid, uuid, text) to anon, authenticated;

-- Issues stock against an order and, per the deposit-system model, debits the
-- cost from the customer's balance in the same operation.
create or replace function public.admin_issue_materials(p_actor_id uuid, p_token text, p_order_id bigint, p_material_id uuid, p_quantity numeric)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; o public.rh_orders; m public.rh_materials; cost numeric; new_qty numeric;
begin
  a := public._rh_admin(p_actor_id, p_token);
  select * into o from public.rh_orders where id = p_order_id for update;
  if o.id is null then raise exception 'order_not_found'; end if;
  if o.status <> 'open' then raise exception 'order_not_open'; end if;
  if not public._rh_admin_branch_ok(a, o.branch_id) then raise exception 'forbidden'; end if;
  select * into m from public.rh_materials where id = p_material_id and branch_id = o.branch_id for update;
  if m.id is null then raise exception 'material_not_found_for_branch'; end if;
  if p_quantity <= 0 then raise exception 'invalid_quantity'; end if;
  new_qty := m.quantity_on_hand - p_quantity;
  if new_qty < 0 then raise exception 'insufficient_stock'; end if;
  cost := m.unit_cost * p_quantity;

  update public.rh_materials set quantity_on_hand = new_qty where id = m.id;
  insert into public.rh_material_movements(material_id, branch_id, type, quantity, related_order_id, created_by)
  values (m.id, o.branch_id, 'out', -p_quantity, o.id, a.id);
  insert into public.rh_order_materials(order_id, material_id, quantity, unit_cost_snapshot)
  values (o.id, m.id, p_quantity, m.unit_cost);
  update public.rh_orders set total_cost = total_cost + cost where id = o.id;

  perform public._rh_apply_transaction(o.customer_id, o.branch_id, 'material_issue', -cost,
    format('%s x %s issued (order #%s)', p_quantity, m.name, o.id), 'order:'||o.id, a.id);
  insert into public.rh_notifications(customer_id, type, message)
  values (o.customer_id, 'material_issued', format('%s x %s issued against order #%s (R%s).', p_quantity, m.name, o.id, cost));

  return jsonb_build_object('quantity_on_hand', new_qty, 'cost', cost);
end $$;
grant execute on function public.admin_issue_materials(uuid, text, bigint, uuid, numeric) to anon, authenticated;

create or replace function public.admin_fulfill_order(p_actor_id uuid, p_token text, p_order_id bigint)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; o public.rh_orders;
begin
  a := public._rh_admin(p_actor_id, p_token);
  select * into o from public.rh_orders where id = p_order_id;
  if o.id is null then raise exception 'not_found'; end if;
  if not public._rh_admin_branch_ok(a, o.branch_id) then raise exception 'forbidden'; end if;
  update public.rh_orders set status = 'fulfilled', fulfilled_at = now() where id = p_order_id;
end $$;
grant execute on function public.admin_fulfill_order(uuid, text, bigint) to anon, authenticated;

create or replace function public.admin_list_orders(p_actor_id uuid, p_token text, p_branch_id uuid default null, p_status text default null, p_customer_id uuid default null, p_limit int default 50, p_offset int default 0)
returns setof jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; b uuid;
begin
  a := public._rh_admin(p_actor_id, p_token);
  b := coalesce(p_branch_id, a.branch_id);
  if b is not null and not public._rh_admin_branch_ok(a, b) then raise exception 'forbidden'; end if;
  return query
    select jsonb_build_object('id', o.id, 'customer_id', o.customer_id, 'customer_name', c.full_name,
      'branch_name', br.name, 'status', o.status, 'description', o.description,
      'total_cost', o.total_cost, 'created_at', o.created_at, 'fulfilled_at', o.fulfilled_at)
    from public.rh_orders o
    join public.rh_customers c on c.id = o.customer_id
    join public.rh_branches br on br.id = o.branch_id
    where (b is null or o.branch_id = b)
      and (p_status is null or o.status = p_status)
      and (p_customer_id is null or o.customer_id = p_customer_id)
    order by o.created_at desc
    limit greatest(p_limit,0) offset greatest(p_offset,0);
end $$;
grant execute on function public.admin_list_orders(uuid, text, uuid, text, uuid, int, int) to anon, authenticated;

create or replace function public.admin_order_detail(p_actor_id uuid, p_token text, p_order_id bigint)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; o public.rh_orders;
begin
  a := public._rh_admin(p_actor_id, p_token);
  select * into o from public.rh_orders where id = p_order_id;
  if o.id is null then raise exception 'not_found'; end if;
  if not public._rh_admin_branch_ok(a, o.branch_id) then raise exception 'forbidden'; end if;
  return (
    select jsonb_build_object('id', o.id, 'customer_id', o.customer_id, 'customer_name', c.full_name,
      'account_number', c.account_number, 'branch_id', o.branch_id, 'branch_name', br.name,
      'status', o.status, 'description', o.description, 'total_cost', o.total_cost,
      'created_at', o.created_at, 'fulfilled_at', o.fulfilled_at,
      'materials', (select coalesce(jsonb_agg(jsonb_build_object(
          'material_id', m.id, 'material_name', m.name, 'quantity', om.quantity,
          'unit_cost', om.unit_cost_snapshot, 'created_at', om.created_at)), '[]'::jsonb)
        from public.rh_order_materials om join public.rh_materials m on m.id = om.material_id
        where om.order_id = o.id))
    from public.rh_orders o
    join public.rh_customers c on c.id = o.customer_id
    join public.rh_branches br on br.id = o.branch_id
    where o.id = p_order_id
  );
end $$;
grant execute on function public.admin_order_detail(uuid, text, bigint) to anon, authenticated;

create or replace function public.admin_list_transactions(p_actor_id uuid, p_token text, p_branch_id uuid default null, p_customer_id uuid default null, p_type text default null, p_from timestamptz default null, p_to timestamptz default null, p_limit int default 50, p_offset int default 0)
returns setof jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a public.rh_admin_users; b uuid;
begin
  a := public._rh_admin(p_actor_id, p_token);
  b := coalesce(p_branch_id, a.branch_id);
  if b is not null and not public._rh_admin_branch_ok(a, b) then raise exception 'forbidden'; end if;
  return query
    select jsonb_build_object('id', t.id, 'customer_id', t.customer_id, 'customer_name', c.full_name,
      'account_number', c.account_number, 'branch_name', br.name, 'type', t.type, 'amount', t.amount,
      'balance_after', t.balance_after, 'description', t.description, 'created_at', t.created_at)
    from public.rh_transactions t
    join public.rh_customers c on c.id = t.customer_id
    left join public.rh_branches br on br.id = t.branch_id
    where (b is null or t.branch_id = b)
      and (p_customer_id is null or t.customer_id = p_customer_id)
      and (p_type is null or t.type = p_type)
      and (p_from is null or t.created_at >= p_from)
      and (p_to is null or t.created_at <= p_to)
    order by t.created_at desc, t.id desc
    limit greatest(p_limit,0) offset greatest(p_offset,0);
end $$;
grant execute on function public.admin_list_transactions(uuid, text, uuid, uuid, text, timestamptz, timestamptz, int, int) to anon, authenticated;

-- ============================================================
--  BOOTSTRAP — creates the first branch + first owner + first staff login.
--  Safe to re-run: only fills in whatever is still missing.
-- ============================================================
do $$
declare b_id uuid;
begin
  select id into b_id from public.rh_branches where code = 'MAIN';
  if b_id is null then
    insert into public.rh_branches(name, code, address)
    values ('Main Branch', 'MAIN', 'Set your address here')
    returning id into b_id;
  end if;

  if not exists (select 1 from public.rh_admin_users where username = 'owner') then
    insert into public.rh_admin_users(username, password_hash, full_name, role, branch_id)
    values ('owner', crypt('ChangeMe123!', gen_salt('bf')), 'Owner', 'owner', null);
  end if;

  if not exists (select 1 from public.rh_admin_users where username = 'admin') then
    insert into public.rh_admin_users(username, password_hash, full_name, role, branch_id)
    values ('admin', crypt('admin', gen_salt('bf')), 'Admin', 'staff', b_id);
  end if;
end $$;

-- ============================================================
--  Logins created:
--    owner / ChangeMe123!   (role: owner, sees/manages every branch)
--    admin / admin          (role: staff, scoped to "Main Branch")
--  ⚠️ "admin/admin" is a deliberately weak placeholder for local testing —
--  change it (or delete the account) before this goes anywhere real.
--  Change passwords via Staff Management in the admin portal once built,
--  or re-run this block after editing the crypt() values above.
-- ============================================================
