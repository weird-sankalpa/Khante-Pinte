-- ============================================================================
-- KHANTE PINTE — Authoritative Order-Ledger Reward Points Engine
-- Recomputes profiles.reward_points directly from delivered earned minus
-- non-cancelled redeemed points on every order insert/update/delete.
-- ============================================================================

create or replace function public.recalculate_user_reward_points(p_user_id uuid)
returns numeric
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_earned numeric := 0;
  v_redeemed numeric := 0;
  v_balance numeric := 0;
begin
  if p_user_id is null then
    return 0;
  end if;

  select
    coalesce(sum(case when status = 'delivered' then coalesce(reward_points_earned, 0) else 0 end), 0),
    coalesce(sum(case when status <> 'cancelled' then coalesce(reward_points_redeemed, 0) else 0 end), 0)
  into v_earned, v_redeemed
  from public.orders
  where user_id = p_user_id;

  v_balance := greatest(0, round((v_earned - v_redeemed)::numeric, 2));

  update public.profiles
    set reward_points = v_balance,
        updated_at = now()
    where id = p_user_id;

  return v_balance;
end;
$function$;

create or replace function public.credit_order_reward_points()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  new.reward_points_awarded := (
    new.status = 'delivered'
    and new.user_id is not null
    and coalesce(new.reward_points_earned, 0) > 0
  );
  new.reward_points_refunded := (
    new.status = 'cancelled'
    and new.user_id is not null
    and coalesce(new.reward_points_redeemed, 0) > 0
  );
  return new;
end;
$function$;

drop trigger if exists trg_credit_order_reward_points on public.orders;
create trigger trg_credit_order_reward_points
  before insert or update of status, user_id, reward_points_earned, reward_points_redeemed on public.orders
  for each row
  execute function public.credit_order_reward_points();

create or replace function public.sync_user_reward_points()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op in ('UPDATE', 'DELETE') and old.user_id is not null then
    perform public.recalculate_user_reward_points(old.user_id);
  end if;

  if tg_op in ('INSERT', 'UPDATE') and new.user_id is not null
     and (tg_op = 'INSERT' or new.user_id is distinct from old.user_id
          or new.status is distinct from old.status
          or new.reward_points_earned is distinct from old.reward_points_earned
          or new.reward_points_redeemed is distinct from old.reward_points_redeemed) then
    perform public.recalculate_user_reward_points(new.user_id);
  end if;

  return coalesce(new, old);
end;
$function$;

drop trigger if exists trg_sync_user_reward_points on public.orders;
create trigger trg_sync_user_reward_points
  after insert or update of status, user_id, reward_points_earned, reward_points_redeemed or delete on public.orders
  for each row
  execute function public.sync_user_reward_points();

revoke execute on function public.recalculate_user_reward_points(uuid) from public, anon, authenticated;
revoke execute on function public.credit_order_reward_points() from public, anon, authenticated;
revoke execute on function public.sync_user_reward_points() from public, anon, authenticated;
