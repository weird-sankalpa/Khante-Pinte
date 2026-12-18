-- ============================================================================
-- KHANTE PINTE — Migration: Food-First Menu Order (Momo at top, Liquors below),
-- Short Ride Rs. 100 / Long Ride Rs. 150 Default, & Delivery Zones Optimization
-- ============================================================================

-- 1. Move Liquors below food items so Momo & food appear at top in "All" menu
UPDATE public.menu_items
SET sort_order = 200 + sort_order
WHERE category = 'liquors' AND sort_order < 200;

-- 2. Default Short Ride delivery charge Rs. 100, Long Ride Rs. 150
ALTER TABLE public.store_settings
  ALTER COLUMN short_delivery_fee SET DEFAULT 100;

UPDATE public.store_settings
SET short_delivery_fee = 100,
    long_delivery_fee = COALESCE(long_delivery_fee, 150),
    delivery_fee = COALESCE(long_delivery_fee, 150),
    updated_at = now()
WHERE id = 1 AND short_delivery_fee = 50;

-- 3. Ensure delivery_zones table, grants, index, RLS, and realtime
CREATE TABLE IF NOT EXISTS public.delivery_zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  charge integer NOT NULL CHECK (charge >= 0),
  keywords text NOT NULL DEFAULT '',
  center_lat double precision,
  center_lng double precision,
  radius_km numeric,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.delivery_zones ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON public.delivery_zones TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.delivery_zones TO authenticated;

CREATE INDEX IF NOT EXISTS idx_delivery_zones_active
  ON public.delivery_zones (is_active)
  WHERE is_active = true;

DROP POLICY IF EXISTS "Anyone reads active zones" ON public.delivery_zones;
DROP POLICY IF EXISTS "Owners manage zones" ON public.delivery_zones;

CREATE POLICY "delivery_zones_select"
  ON public.delivery_zones
  FOR SELECT
  TO anon, authenticated
  USING (is_active OR private.is_owner());

CREATE POLICY "delivery_zones_owner_insert"
  ON public.delivery_zones
  FOR INSERT
  TO authenticated
  WITH CHECK (private.is_owner());

CREATE POLICY "delivery_zones_owner_update"
  ON public.delivery_zones
  FOR UPDATE
  TO authenticated
  USING (private.is_owner())
  WITH CHECK (private.is_owner());

CREATE POLICY "delivery_zones_owner_delete"
  ON public.delivery_zones
  FOR DELETE
  TO authenticated
  USING (private.is_owner());

-- 4. Owner-switchable Customer UI Mode ('v1' Classic | 'v2' Modern App)
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS customer_ui_mode text NOT NULL DEFAULT 'v1'
  CHECK (customer_ui_mode IN ('v1', 'v2'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'delivery_zones'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.delivery_zones;
  END IF;
END $$;
