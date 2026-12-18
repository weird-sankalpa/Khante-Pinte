-- ============================================================================
-- KHANTE PINTE — Migration: Inventory, Vendors, Delivery 100/150, 9PM–4AM,
-- Customer Reward Points (1 pt per Rs. 500), & Initial Liquor Bottles
-- ============================================================================

-- 1. Expand menu_items categories & add inventory fields
alter table public.menu_items
  drop constraint if exists menu_items_category_check;

alter table public.menu_items
  add constraint menu_items_category_check check (
    category in (
      'momo', 'khaja', 'starter', 'shitan', 'bhojan', 'curry',
      'pizza', 'burger', 'salad', 'sweets', 'beverages',
      'liquors', 'party', 'cigarettes'
    )
  );

alter table public.menu_items
  add column if not exists cost_price numeric(10,2) not null default 0,
  add column if not exists stock_qty integer not null default 20,
  add column if not exists vendor_id uuid;

-- 2. Create Vendors & Vendor Purchases tables
create table if not exists public.vendors (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text not null default '',
  address text not null default 'Biratnagar',
  category text not null default 'liquors',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.vendor_purchases (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid not null references public.vendors(id) on delete cascade,
  menu_item_id uuid references public.menu_items(id) on delete set null,
  item_name text not null,
  category text not null default 'liquors',
  quantity integer not null default 1,
  unit_cost numeric(10,2) not null default 0,
  total_cost numeric(10,2) not null default 0,
  invoice_no text not null default '',
  notes text not null default '',
  purchased_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null
);

alter table public.vendors enable row level security;
alter table public.vendor_purchases enable row level security;

drop policy if exists "Owners manage vendors" on public.vendors;
create policy "Owners manage vendors"
  on public.vendors for all
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'owner'))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'owner'));

drop policy if exists "Owners manage vendor purchases" on public.vendor_purchases;
create policy "Owners manage vendor purchases"
  on public.vendor_purchases for all
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'owner'))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'owner'));

grant select, insert, update, delete on public.vendors to authenticated;
grant select, insert, update, delete on public.vendor_purchases to authenticated;
grant all on public.vendors to service_role;
grant all on public.vendor_purchases to service_role;

-- 3. Customer Profile Extras & Dynamic Reward Points + Loyalty Tiers
alter table public.profiles
  add column if not exists avatar_url text not null default '',
  add column if not exists saved_addresses jsonb not null default '[]'::jsonb,
  add column if not exists reward_points numeric(10,2) not null default 0;

alter table public.orders
  add column if not exists reward_points_earned numeric(10,2) not null default 0,
  add column if not exists reward_points_redeemed numeric(10,2) not null default 0,
  add column if not exists reward_points_awarded boolean not null default false;

alter table public.store_settings
  add column if not exists rewards_enabled boolean not null default true,
  add column if not exists reward_spend_per_point numeric(10,2) not null default 500,
  add column if not exists reward_points_per_spend numeric(10,2) not null default 1,
  add column if not exists reward_point_value numeric(10,2) not null default 10,
  add column if not exists reward_tiers jsonb not null default '[
    {"name":"Bronze","min":0,"max":25,"discount_pct":0,"free_delivery":false,"icon":"fa-medal","color":"#b45309","perk":"Starter tier — earn points on every delivered order"},
    {"name":"Silver","min":25,"max":40,"discount_pct":3,"free_delivery":false,"icon":"fa-award","color":"#64748b","perk":"3% instant tier discount on orders"},
    {"name":"Gold","min":40,"max":60,"discount_pct":5,"free_delivery":false,"icon":"fa-crown","color":"#d97706","perk":"5% instant tier discount on orders"},
    {"name":"Platinum","min":60,"max":80,"discount_pct":7,"free_delivery":false,"icon":"fa-shield-halved","color":"#0ea5e9","perk":"7% instant tier discount + priority prep"},
    {"name":"Diamond","min":80,"max":100,"discount_pct":10,"free_delivery":false,"icon":"fa-gem","color":"#2563eb","perk":"10% instant tier discount on orders"},
    {"name":"Diamond 2","min":100,"max":125,"discount_pct":12,"free_delivery":false,"icon":"fa-gem","color":"#7c3aed","perk":"12% instant tier discount on orders"},
    {"name":"Diamond 3","min":125,"max":150,"discount_pct":15,"free_delivery":true,"icon":"fa-trophy","color":"#772728","perk":"15% VIP discount + Free Delivery"}
  ]'::jsonb;

-- Credit customer reward points ONLY after order is successfully delivered
create or replace function public.credit_order_reward_points()
returns trigger
language plpgsql
security definer
as $$
begin
  if new.status = 'delivered'
     and coalesce(old.status, '') <> 'delivered'
     and new.user_id is not null
     and coalesce(new.reward_points_earned, 0) > 0
     and coalesce(new.reward_points_awarded, false) = false then
    update public.profiles
    set reward_points = round((coalesce(reward_points, 0) + new.reward_points_earned)::numeric, 2),
        updated_at = now()
    where id = new.user_id;
    new.reward_points_awarded := true;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_credit_order_reward_points on public.orders;
create trigger trg_credit_order_reward_points
  before update on public.orders
  for each row
  execute function public.credit_order_reward_points();

-- Allow authenticated customers to update their own profile fields (photo, name, phone, email, saved addresses)
drop policy if exists "Users update own profile" on public.profiles;
create policy "Users update own profile"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- 4. Update Delivery Fees: Short Ride Rs. 100 / Long Ride Rs. 150
update public.store_settings
set short_delivery_fee = 100,
    long_delivery_fee = 150,
    delivery_fee = 150,
    updated_at = now()
where id = 1;

-- 5. Seed Initial Liquor Inventory Items (with matching bottle images)
insert into public.menu_items (name, price, category, icon, image_url, badge, is_veg, available, stock_qty, description, sort_order)
select v.name, v.price, 'liquors', 'fa-wine-bottle', v.img, 'Liquor', false, true, 12, v.descr, v.sorder
from (values
  ('Signature Red (Full)',      3400, 'assets/menu/signature-red.jpg',   '750 ml Full Bottle • Biratnagar Night Delivery',    1),
  ('Signature Red (Half)',      1750, 'assets/menu/signature-red.jpg',   '375 ml Half Bottle • Biratnagar Night Delivery',    2),
  ('Signature Red (Quarter)',    900, 'assets/menu/signature-red.jpg',   '180 ml Quarter Bottle • Biratnagar Night Delivery', 3),
  ('Signature Green (Full)',    3200, 'assets/menu/signature-green.jpg', '750 ml Full Bottle • Biratnagar Night Delivery',    4),
  ('Signature Green (Half)',    1650, 'assets/menu/signature-green.jpg', '375 ml Half Bottle • Biratnagar Night Delivery',    5),
  ('Signature Green (Quarter)',  850, 'assets/menu/signature-green.jpg', '180 ml Quarter Bottle • Biratnagar Night Delivery', 6),
  ('Black Chimney (Full)',      4400, 'assets/menu/black-chimney.jpg',   '750 ml Full Bottle • Biratnagar Night Delivery',    7),
  ('Black Chimney (Half)',      2250, 'assets/menu/black-chimney.jpg',   '375 ml Half Bottle • Biratnagar Night Delivery',    8),
  ('Black Chimney (Quarter)',   1150, 'assets/menu/black-chimney.jpg',   '180 ml Quarter Bottle • Biratnagar Night Delivery', 9)
) as v(name, price, img, descr, sorder)
where not exists (
  select 1 from public.menu_items m where lower(m.name) = lower(v.name)
);
