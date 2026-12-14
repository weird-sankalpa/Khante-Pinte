-- ============================================================================
-- Khante Pinte — Rider Pay Types (Fixed Salary, Distance-Based Commission,
-- and Salary + Commission) & Owner-Configurable Commission Rules
-- Run this once in Supabase Dashboard -> SQL Editor
-- ============================================================================

-- 1. Riders: pay_type ('commission' | 'salary' | 'salary_commission') & salary/commission fields
ALTER TABLE public.riders
  DROP CONSTRAINT IF EXISTS riders_pay_type_check;

ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS pay_type text DEFAULT 'salary_commission',
  ADD COLUMN IF NOT EXISTS fixed_salary numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS monthly_salary numeric DEFAULT 15000,
  ADD COLUMN IF NOT EXISTS per_delivery_rate numeric DEFAULT 50,
  ADD COLUMN IF NOT EXISTS monthly_sales_target numeric DEFAULT 300000,
  ADD COLUMN IF NOT EXISTS commission_rate numeric DEFAULT 2;

UPDATE public.riders
SET
  pay_type = CASE
    WHEN LOWER(TRIM(COALESCE(pay_type, ''))) IN ('salary', 'fixed', 'fixed_salary', 'monthly') THEN 'salary'
    WHEN LOWER(TRIM(COALESCE(pay_type, ''))) = 'commission' THEN 'commission'
    ELSE 'salary_commission'
  END,
  fixed_salary = COALESCE(fixed_salary, monthly_salary, 0),
  monthly_salary = COALESCE(monthly_salary, fixed_salary, 15000),
  per_delivery_rate = COALESCE(per_delivery_rate, 50),
  monthly_sales_target = COALESCE(monthly_sales_target, 300000),
  commission_rate = COALESCE(commission_rate, 2);

ALTER TABLE public.riders
  ALTER COLUMN pay_type SET DEFAULT 'salary_commission',
  ALTER COLUMN pay_type SET NOT NULL,
  ALTER COLUMN fixed_salary SET DEFAULT 0,
  ALTER COLUMN fixed_salary SET NOT NULL;

ALTER TABLE public.riders
  ADD CONSTRAINT riders_pay_type_check CHECK (pay_type IN ('commission', 'salary', 'salary_commission'));

-- 2. Orders: ride_type ('short' | 'long') alongside delivery_ride_type for distance-based rider commission
ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_ride_type_check;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS ride_type text DEFAULT 'short';

UPDATE public.orders
SET ride_type = CASE
  WHEN LOWER(TRIM(COALESCE(ride_type, delivery_ride_type, ''))) = 'long' THEN 'long'
  ELSE 'short'
END;

ALTER TABLE public.orders
  ALTER COLUMN ride_type SET DEFAULT 'short',
  ALTER COLUMN ride_type SET NOT NULL;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_ride_type_check CHECK (ride_type IN ('short', 'long'));

-- 3. Store Settings: Owner-configurable short/long ride commission rates & milestone bonus
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS short_ride_commission numeric NOT NULL DEFAULT 75,
  ADD COLUMN IF NOT EXISTS long_ride_commission numeric NOT NULL DEFAULT 150,
  ADD COLUMN IF NOT EXISTS milestone_order_threshold numeric NOT NULL DEFAULT 312000,
  ADD COLUMN IF NOT EXISTS milestone_bonus_pct numeric NOT NULL DEFAULT 2;

UPDATE public.store_settings
SET
  short_ride_commission = COALESCE(short_ride_commission, 75),
  long_ride_commission = COALESCE(long_ride_commission, 150),
  milestone_order_threshold = COALESCE(milestone_order_threshold, 312000),
  milestone_bonus_pct = COALESCE(milestone_bonus_pct, 2)
WHERE id = 1;
