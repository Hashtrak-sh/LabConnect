-- The price of a test is on the test itself (scope_line), not in a published price list. A booking
-- keeps its own copy (booking_line), so a later price change never alters an existing booking.

ALTER TABLE "scope_line"
  ADD COLUMN "price_paise" BIGINT,
  ADD COLUMN "sample_prep_paise" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "gst_rate_bp" INTEGER NOT NULL DEFAULT 1800,
  ADD COLUMN "sample_qty" DECIMAL(12,3),
  ADD COLUMN "sample_unit_node_id" UUID,
  ADD COLUMN "packaging_instructions" TEXT,
  ADD COLUMN "tat_days" INTEGER,
  ADD COLUMN "is_available" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "scope_line" ADD CONSTRAINT "scope_line_sample_unit_node_id_fkey"
  FOREIGN KEY ("sample_unit_node_id") REFERENCES "md_node"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A line is either not priced, or priced with everything a booking needs.
ALTER TABLE "scope_line" ADD CONSTRAINT "ck_scope_line_price" -- C-58
  CHECK ("sample_prep_paise" >= 0 AND "gst_rate_bp" BETWEEN 0 AND 2800
     AND (("price_paise" IS NULL)
       OR ("price_paise" >= 0 AND "sample_qty" > 0 AND "sample_unit_node_id" IS NOT NULL AND "tat_days" > 0
           AND "sample_qty" IS NOT NULL AND "tat_days" IS NOT NULL)));

-- `scope_line` is public, so it has no row-level security: the price of a test is written only by its
-- lab, the platform or a system job. Roles that bypass row security (migrations, seeds) are not checked.
CREATE FUNCTION trg_scope_line_price_owner() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_price text[] := ARRAY['price_paise','sample_prep_paise','gst_rate_bp','sample_qty','sample_unit_node_id',
                          'packaging_instructions','tat_days','is_available'];
  k text;
BEGIN
  IF NOT row_security_active('booking'::regclass) OR app_is_privileged() OR app_is_org(NEW.organisation_id) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.price_paise IS NOT NULL THEN
      RAISE EXCEPTION 'only the lab sets the price of its tests' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  FOREACH k IN ARRAY v_price LOOP
    IF (to_jsonb(NEW) -> k) IS DISTINCT FROM (to_jsonb(OLD) -> k) THEN
      RAISE EXCEPTION 'only the lab sets the price of its tests' USING ERRCODE = '42501';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_scope_line_price_owner BEFORE INSERT OR UPDATE ON scope_line
  FOR EACH ROW EXECUTE FUNCTION trg_scope_line_price_owner();

DROP TRIGGER trg_assert_md_node ON scope_line;
CREATE TRIGGER trg_assert_md_node BEFORE INSERT OR UPDATE ON scope_line FOR EACH ROW EXECUTE FUNCTION trg_assert_md_node(
  'discipline_node_id', 'SCOPE', 'DISCIPLINE', 'group_node_id', 'SCOPE', 'GROUP', 'product_node_id', 'SCOPE', 'PRODUCT',
  'parameter_node_id', 'SCOPE', 'PARAMETER', 'method_node_id', 'METHOD', '', 'range_unit_node_id', 'UNIT', '',
  'sample_unit_node_id', 'UNIT', '');

-- Bookings no longer point at a price list, a price item or a scope line version.
ALTER TABLE "booking" ALTER COLUMN "price_list_id" DROP NOT NULL;
ALTER TABLE "booking_line" ALTER COLUMN "scope_line_version_id" DROP NOT NULL,
                           ALTER COLUMN "price_item_id" DROP NOT NULL;

-- C-11, C-46: as before, without the price item check, and the prices of a line may also change
-- while a counter-offer is open (the lab may propose a revised price).
CREATE OR REPLACE FUNCTION trg_booking_line_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_booking booking%ROWTYPE;
  v_identity text[] := ARRAY['line_no', 'scope_line_id', 'snapshot'];
  v_prices text[] := ARRAY['unit_price_paise', 'sample_prep_paise', 'gst_rate_bp', 'gst_paise', 'line_total_paise'];
  k text;
BEGIN
  SELECT * INTO v_booking FROM booking WHERE id = COALESCE(NEW.booking_id, OLD.booking_id);
  IF v_booking.status <> 'REQUESTED' THEN
    IF TG_OP IN ('INSERT', 'DELETE') THEN
      RAISE EXCEPTION 'lines cannot be added or removed once the booking is no longer REQUESTED' USING ERRCODE = 'LC003';
    END IF;
    FOREACH k IN ARRAY (CASE WHEN v_booking.status = 'COUNTERED' THEN v_identity ELSE v_identity || v_prices END) LOOP
      IF (to_jsonb(NEW) -> k) IS DISTINCT FROM (to_jsonb(OLD) -> k) THEN
        RAISE EXCEPTION 'booking_line.% is frozen once the booking is no longer REQUESTED', k USING ERRCODE = 'LC003';
      END IF;
    END LOOP;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM scope_line WHERE id = NEW.scope_line_id AND lab_site_id = v_booking.lab_site_id) THEN
    RAISE EXCEPTION 'the scope line is not on the lab site of the booking' USING ERRCODE = 'LC004';
  END IF;
  RETURN NEW;
END
$$;

-- C-43: totals are frozen once the booking leaves REQUESTED, except that accepting a counter-offer
-- (COUNTERED to ACCEPTED, in the same statement as the status) may set the agreed totals.
CREATE OR REPLACE FUNCTION trg_booking_status_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_transition text := NULLIF(current_setting('app.transition_id', true), '');
  v_from booking_status := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.status END;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    IF v_transition IS NULL THEN
      RAISE EXCEPTION 'booking status can only be changed by the booking engine (app.transition_id is not set)'
        USING ERRCODE = 'LC002';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM booking_transition
       WHERE transition_id = v_transition AND from_status IS NOT DISTINCT FROM v_from AND to_status = NEW.status
    ) THEN
      RAISE EXCEPTION 'transition % does not lead from % to %', v_transition, COALESCE(v_from::text, '(new)'), NEW.status
        USING ERRCODE = 'LC002';
    END IF;
    NEW.status_changed_at := now();
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'REQUESTED'
     AND NOT (OLD.status = 'COUNTERED' AND NEW.status = 'ACCEPTED')
     AND (NEW.subtotal_paise, NEW.gst_paise, NEW.platform_fee_paise, NEW.total_paise)
         IS DISTINCT FROM (OLD.subtotal_paise, OLD.gst_paise, OLD.platform_fee_paise, OLD.total_paise) THEN
    RAISE EXCEPTION 'booking totals are frozen once the booking is no longer REQUESTED' USING ERRCODE = 'LC003';
  END IF;
  RETURN NEW;
END
$$;
