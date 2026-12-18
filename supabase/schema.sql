-- CitySpawn database (Supabase Postgres). Owner-only reads, server-only grant writes.
create table if not exists purchases (
  session_id text primary key,                 -- Stripe Checkout session (unique purchase id)
  user_id uuid not null references auth.users(id) on delete cascade,
  sku text not null,
  amount_cents integer,
  currency text,
  state text not null check (state in ('pending','processing','paid','failed','canceled','refunded')),
  paid_at timestamptz,
  payment_intent text unique,
  refunded_at timestamptz,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);
create table if not exists stripe_events (id text primary key, received_at timestamptz not null default now());
create table if not exists allowance (user_id uuid references auth.users(id) on delete cascade, day date, used_ms integer not null default 0 check (used_ms between 0 and 300000), primary key (user_id, day));
create table if not exists saves (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, nickname text not null, lat double precision not null, lon double precision not null, payload jsonb not null, created_at timestamptz default now());
create table if not exists audit_log (id bigserial primary key, at timestamptz default now(), kind text, detail jsonb);

alter table purchases enable row level security;
alter table allowance enable row level security;
alter table saves enable row level security;
alter table stripe_events enable row level security;
alter table audit_log enable row level security;
-- Players read their own rows; only the service role (server) writes grants.
create policy "own purchases" on purchases for select using (auth.uid() = user_id);
create policy "own allowance" on allowance for select using (auth.uid() = user_id);
create policy "own saves read" on saves for select using (auth.uid() = user_id);
create policy "own saves write" on saves for insert with check (auth.uid() = user_id);
create policy "own saves update" on saves for update using (auth.uid() = user_id);
create policy "own saves delete" on saves for delete using (auth.uid() = user_id);

-- Transactional upsert: a refunded purchase can never be flipped back to paid.
create or replace function upsert_purchase(p jsonb) returns purchases language plpgsql security definer as $$
declare r purchases;
begin
  insert into purchases (session_id,user_id,sku,amount_cents,currency,state,paid_at,payment_intent,refunded_at,expires_at)
  values (p->>'session_id',(p->>'user_id')::uuid,p->>'sku',(p->>'amount_cents')::int,p->>'currency',p->>'state',(p->>'paid_at')::timestamptz,p->>'payment_intent',(p->>'refunded_at')::timestamptz,(p->>'expires_at')::timestamptz)
  on conflict (session_id) do update set
    state = case when purchases.state = 'refunded' then 'refunded' else excluded.state end,
    paid_at = coalesce(purchases.paid_at, excluded.paid_at),
    payment_intent = coalesce(excluded.payment_intent, purchases.payment_intent),
    refunded_at = coalesce(excluded.refunded_at, purchases.refunded_at),
    updated_at = now()
  returning * into r;
  return r;
end $$;
revoke all on function upsert_purchase(jsonb) from public, anon, authenticated;

create or replace function add_allowance(uid uuid, d date, delta integer) returns integer language sql security definer as $$
  insert into allowance (user_id, day, used_ms) values (uid, d, least(300000, greatest(0, least(delta, 15000))))
  on conflict (user_id, day) do update set used_ms = least(300000, allowance.used_ms + greatest(0, least(delta, 15000)))
  returning used_ms;
$$;
revoke all on function add_allowance(uuid, date, integer) from public, anon, authenticated;
