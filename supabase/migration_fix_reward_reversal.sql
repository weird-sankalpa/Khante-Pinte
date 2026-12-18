-- ============================================================================
-- KHANTE PINTE — Fix Reward Points Reversal & Rider Completed Trips Sync
-- Reverses mistakenly awarded reward points if an order is moved out of
-- 'delivered' (e.g. mistakenly marked delivered then cancelled), refunds
-- redeemed points on cancellation, and keeps riders.completed_trips synced.
-- ============================================================================

alter table public.orders
  add column if not exists reward_points_refunded boolean not null default false;

create or replace function public.credit_order_reward_points()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  -- A. Order transitioned TO delivered: award earned points once
  if new.status = 'delivered'
     and coalesce(old.status, '') <> 'delivered'
     and new.user_id is not null
     and coalesce(new.reward_points_earned, 0) > 0
     and coalesce(old.reward_points_awarded, false) = false then
    update public.profiles
      set reward_points = round((coalesce(reward_points, 0) + new.reward_points_earned)::numeric, 2),
          updated_at = now()
      where id = new.user_id;
    new.reward_points_awarded := true;
  end if;

  -- B. Order moved AWAY from delivered (e.g. mistakenly delivered -> cancelled / pending):
  --    decrease/reverse the previously awarded earned points and clear the flag
  if new.status <> 'delivered'
     and coalesce(old.reward_points_awarded, false) = true then
    if old.user_id is not null and coalesce(old.reward_points_earned, 0) > 0 then
      update public.profiles
        set reward_points = greatest(0, round((coalesce(reward_points, 0) - old.reward_points_earned)::numeric, 2)),
            updated_at = now()
        where id = old.user_id;
    end if;
    new.reward_points_awarded := false;
  end if;

  -- C. Order transitioned TO cancelled: refund any redeemed points once
  if new.status = 'cancelled'
     and coalesce(old.status, '') <> 'cancelled'
     and old.user_id is not null
     and coalesce(old.reward_points_redeemed, 0) > 0
     and coalesce(old.reward_points_refunded, false) = false then
    update public.profiles
      set reward_points = round((coalesce(reward_points, 0) + old.reward_points_redeemed)::numeric, 2),
          updated_at = now()
      where id = old.user_id;
    new.reward_points_refunded := true;
  end if;

  -- D. Order moved OUT of cancelled (uncancelled): re-deduct previously refunded redeemed points
  if old.status = 'cancelled'
     and new.status <> 'cancelled'
     and new.user_id is not null
     and coalesce(old.reward_points_refunded, false) = true
     and coalesce(new.reward_points_redeemed, 0) > 0 then
    update public.profiles
      set reward_points = greatest(0, round((coalesce(reward_points, 0) - new.reward_points_redeemed)::numeric, 2)),
          updated_at = now()
      where id = new.user_id;
    new.reward_points_refunded := false;
  end if;

  return new;
end;
$function$;

create or replace function public.sync_rider_completed_trips()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op in ('UPDATE', 'DELETE') and old.rider_id is not null then
    update public.riders
      set completed_trips = (
        select count(*)::int from public.orders
        where rider_id = old.rider_id and status = 'delivered'
      )
      where id = old.rider_id;
  end if;

  if tg_op in ('INSERT', 'UPDATE') and new.rider_id is not null
     and (tg_op = 'INSERT' or new.rider_id is distinct from old.rider_id or new.status is distinct from old.status) then
    update public.riders
      set completed_trips = (
        select count(*)::int from public.orders
        where rider_id = new.rider_id and status = 'delivered'
      )
      where id = new.rider_id;
  end if;

  return coalesce(new, old);
end;
$function$;

drop trigger if exists trg_sync_rider_completed_trips on public.orders;
create trigger trg_sync_rider_completed_trips
  after insert or update of status, rider_id or delete on public.orders
  for each row
  execute function public.sync_rider_completed_trips();

revoke execute on function public.credit_order_reward_points() from public, anon, authenticated;
revoke execute on function public.sync_rider_completed_trips() from public, anon, authenticated;
