-- ============================================================================
-- KHANTE PINTE — Migration: Customer Order Reviews (Post-Delivery),
-- Owner Cancellation Optional Note, & Rider Payroll Settlement Cycles
-- ============================================================================

-- 1. Order Reviews (after delivery) & Owner Cancellation Optional Note
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS review_rating integer CHECK (review_rating IS NULL OR (review_rating >= 1 AND review_rating <= 5)),
  ADD COLUMN IF NOT EXISTS review_note text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS review_tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_reason text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

-- 2. Riders pay_type constraint & payroll cycle columns
ALTER TABLE public.riders
  DROP CONSTRAINT IF EXISTS riders_pay_type_check;

ALTER TABLE public.riders
  ADD CONSTRAINT riders_pay_type_check
  CHECK (pay_type IN ('commission', 'salary', 'salary_commission'));

ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS payroll_cycle_start timestamptz,
  ADD COLUMN IF NOT EXISTS last_paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_paid_amount integer NOT NULL DEFAULT 0;

-- 3. Rider Payouts History Table
CREATE TABLE IF NOT EXISTS public.rider_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id uuid NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL DEFAULT now(),
  pay_type text NOT NULL DEFAULT 'salary_commission',
  deliveries_count integer NOT NULL DEFAULT 0,
  sales_total integer NOT NULL DEFAULT 0,
  base_salary integer NOT NULL DEFAULT 0,
  drop_commission integer NOT NULL DEFAULT 0,
  target_bonus integer NOT NULL DEFAULT 0,
  tips_total integer NOT NULL DEFAULT 0,
  total_paid integer NOT NULL DEFAULT 0 CHECK (total_paid >= 0),
  note text NOT NULL DEFAULT '',
  paid_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  paid_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS settled_payout_id uuid REFERENCES public.rider_payouts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_rider_payouts_rider_id ON public.rider_payouts (rider_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_unsettled_rider ON public.orders (rider_id) WHERE status = 'delivered' AND settled_payout_id IS NULL;

-- 4. RLS & Grants for rider_payouts
ALTER TABLE public.rider_payouts ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.rider_payouts TO authenticated;
GRANT ALL ON public.rider_payouts TO service_role;

DROP POLICY IF EXISTS "rider_payouts_select" ON public.rider_payouts;
CREATE POLICY "rider_payouts_select"
  ON public.rider_payouts
  FOR SELECT
  TO authenticated
  USING (
    private.is_owner()
    OR rider_id IN (SELECT r.id FROM public.riders r WHERE r.user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "rider_payouts_owner_insert" ON public.rider_payouts;
CREATE POLICY "rider_payouts_owner_insert"
  ON public.rider_payouts
  FOR INSERT
  TO authenticated
  WITH CHECK (private.is_owner());

DROP POLICY IF EXISTS "rider_payouts_owner_update" ON public.rider_payouts;
CREATE POLICY "rider_payouts_owner_update"
  ON public.rider_payouts
  FOR UPDATE
  TO authenticated
  USING (private.is_owner())
  WITH CHECK (private.is_owner());

DROP POLICY IF EXISTS "rider_payouts_owner_delete" ON public.rider_payouts;
CREATE POLICY "rider_payouts_owner_delete"
  ON public.rider_payouts
  FOR DELETE
  TO authenticated
  USING (private.is_owner());

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'rider_payouts'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.rider_payouts;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'riders'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.riders;
  END IF;
END $$;

create index if not exists idx_orders_settled_payout_id on public.orders (settled_payout_id) where settled_payout_id is not null;
create index if not exists idx_rider_payouts_paid_by on public.rider_payouts (paid_by) where paid_by is not null;
