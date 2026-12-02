-- Sample journey of the 30 November specification: one lab user per site, samples instead of forms
-- and signed package labels, the buyer's own dispatch, one intake record, and the small tables the
-- later parts need (flags, consents, accreditation events, test packages). The tables they replace
-- stay until the removal migration.

-- ===================================================================
-- Roles: LAB_MAKER and LAB_CHECKER become one LAB_USER
-- ===================================================================
DROP INDEX "uq_membership_role_one_lab_role";
DROP INDEX "uq_membership_role_active";
DROP TRIGGER trg_role_matches_org_type ON membership_role;
CREATE TYPE "role_code_new" AS ENUM ('CUSTOMER_ADMIN', 'CUSTOMER_REQUESTER', 'CUSTOMER_FINANCE', 'LAB_USER', 'PLATFORM_OPS', 'PLATFORM_DATA_STEWARD', 'PLATFORM_FINANCE', 'PLATFORM_ADMIN');
CREATE FUNCTION pg_temp.lab_role(r text) RETURNS "role_code_new" LANGUAGE sql IMMUTABLE AS
  $$ SELECT (CASE WHEN r IN ('LAB_MAKER', 'LAB_CHECKER') THEN 'LAB_USER' ELSE r END)::"role_code_new" $$;
ALTER TABLE "membership_role" ALTER COLUMN "role" TYPE "role_code_new" USING pg_temp.lab_role("role"::text);
ALTER TABLE "invitation" ALTER COLUMN "roles" TYPE "role_code_new"[]
  USING replace(replace("roles"::text, 'LAB_MAKER', 'LAB_USER'), 'LAB_CHECKER', 'LAB_USER')::"role_code_new"[];
ALTER TABLE "booking_status_history" ALTER COLUMN "actor_role" TYPE "role_code_new" USING pg_temp.lab_role("actor_role"::text);
ALTER TABLE "custody_event" ALTER COLUMN "actor_role" TYPE "role_code_new" USING pg_temp.lab_role("actor_role"::text);
ALTER TABLE "audit_log" ALTER COLUMN "actor_role" TYPE "role_code_new" USING pg_temp.lab_role("actor_role"::text);
DROP TYPE "role_code";
ALTER TYPE "role_code_new" RENAME TO "role_code";
CREATE UNIQUE INDEX "uq_membership_role_active" ON "membership_role"("membership_id", "role") WHERE ("revoked_at" IS NULL);
CREATE UNIQUE INDEX "uq_membership_role_one_lab_role" ON "membership_role"("membership_id") WHERE ((role = 'LAB_USER'::role_code) AND (revoked_at IS NULL));
CREATE TRIGGER trg_role_matches_org_type BEFORE INSERT OR UPDATE OF role, membership_id ON membership_role
  FOR EACH ROW EXECUTE FUNCTION trg_role_matches_org_type();

-- One lab user signs what they recorded: the two-person rules of receipts, reports and labels end.
ALTER TABLE "receipt_record" DROP CONSTRAINT "ck_receipt_record_maker_checker";
ALTER TABLE "report_version" DROP CONSTRAINT "ck_report_version_maker_checker";
ALTER TABLE "label_print" DROP CONSTRAINT "ck_label_print_approver";

-- ===================================================================
-- Booking states
-- ===================================================================
ALTER TABLE "booking" DROP CONSTRAINT "ck_booking_state";
DROP TRIGGER trg_booking_status_guard ON booking;
DROP INDEX "uq_booking_transition";
DELETE FROM booking_transition;
CREATE TYPE "booking_status_new" AS ENUM ('REQUESTED', 'COUNTERED', 'ACCEPTED', 'PAID', 'HANDOVER_SET', 'SHIPPED', 'ON_HOLD', 'RECEIVED', 'UNDER_TEST', 'REPORT_IN_REVIEW', 'REPORT_RELEASED', 'DISPUTED', 'COMPLETED', 'REJECTED', 'EXPIRED', 'EXPIRED_UNPAID', 'INTAKE_REJECTED', 'CANCELLED');
CREATE FUNCTION pg_temp.new_status(s text) RETURNS "booking_status_new" LANGUAGE sql IMMUTABLE AS
  $$ SELECT (CASE s WHEN 'SAMPLE_RECORDED' THEN 'HANDOVER_SET' WHEN 'NO_SHOW' THEN 'EXPIRED' ELSE s END)::"booking_status_new" $$;
ALTER TABLE "booking" ALTER COLUMN "status" TYPE "booking_status_new" USING pg_temp.new_status("status"::text);
ALTER TABLE "booking_status_history"
  ALTER COLUMN "from_status" TYPE "booking_status_new" USING pg_temp.new_status("from_status"::text),
  ALTER COLUMN "to_status" TYPE "booking_status_new" USING pg_temp.new_status("to_status"::text);
ALTER TABLE "booking_transition"
  ALTER COLUMN "from_status" TYPE "booking_status_new" USING pg_temp.new_status("from_status"::text),
  ALTER COLUMN "to_status" TYPE "booking_status_new" USING pg_temp.new_status("to_status"::text);
DROP TYPE "booking_status";
ALTER TYPE "booking_status_new" RENAME TO "booking_status";
CREATE UNIQUE INDEX "uq_booking_transition" ON "booking_transition" ("transition_id", "from_status") NULLS NOT DISTINCT;
ALTER TABLE "booking" ADD CONSTRAINT "ck_booking_state" -- C-44
  CHECK (("status" <> 'CANCELLED' OR ("cancellation_code_node_id" IS NOT NULL AND "cancelled_by_party" IS NOT NULL))
     AND ("status" <> 'REJECTED' OR "rejection_reason_node_id" IS NOT NULL)
     AND ("frozen_at" IS NULL OR "frozen_reason" IS NOT NULL)
     AND "declared_package_count" BETWEEN 1 AND 50
     AND "currency" = 'INR');
CREATE TRIGGER trg_booking_status_guard BEFORE INSERT OR UPDATE ON booking
  FOR EACH ROW EXECUTE FUNCTION trg_booking_status_guard();
INSERT INTO booking_transition (seq, transition_id, from_status, to_status) VALUES
  ( 1, 'T-01', NULL,               'REQUESTED'),
  ( 2, 'T-02', 'REQUESTED',        'REQUESTED'),
  ( 3, 'T-03', 'REQUESTED',        'ACCEPTED'),
  ( 4, 'T-04', 'REQUESTED',        'COUNTERED'),
  ( 5, 'T-05', 'REQUESTED',        'REJECTED'),
  ( 6, 'T-06', 'REQUESTED',        'EXPIRED'),
  ( 7, 'T-07', 'COUNTERED',        'ACCEPTED'),
  ( 8, 'T-08', 'COUNTERED',        'EXPIRED'),
  ( 9, 'T-09', 'ACCEPTED',         'PAID'),
  (10, 'T-10', 'ACCEPTED',         'EXPIRED_UNPAID'),
  (11, 'T-11', 'PAID',             'HANDOVER_SET'),
  (12, 'T-12', 'HANDOVER_SET',     'SHIPPED'),
  (13, 'T-13', 'HANDOVER_SET',     'RECEIVED'),
  (14, 'T-13', 'SHIPPED',          'RECEIVED'),
  (15, 'T-14', 'HANDOVER_SET',     'ON_HOLD'),
  (16, 'T-14', 'SHIPPED',          'ON_HOLD'),
  (17, 'T-15', 'HANDOVER_SET',     'INTAKE_REJECTED'),
  (18, 'T-15', 'SHIPPED',          'INTAKE_REJECTED'),
  (19, 'T-16', 'ON_HOLD',          'RECEIVED'),
  (20, 'T-17', 'ON_HOLD',          'HANDOVER_SET'),
  (21, 'T-18', 'RECEIVED',         'UNDER_TEST'),
  (22, 'T-19', 'UNDER_TEST',       'REPORT_IN_REVIEW'),
  (23, 'T-20', 'REPORT_IN_REVIEW', 'UNDER_TEST'),
  (24, 'T-21', 'REPORT_IN_REVIEW', 'REPORT_RELEASED'),
  (25, 'T-22', 'REPORT_RELEASED',  'DISPUTED'),
  (26, 'T-23', 'REPORT_RELEASED',  'COMPLETED'),
  (27, 'T-24', 'DISPUTED',         'COMPLETED'),
  (28, 'T-25', 'REQUESTED',        'CANCELLED'),
  (29, 'T-25', 'COUNTERED',        'CANCELLED'),
  (30, 'T-25', 'ACCEPTED',         'CANCELLED'),
  (31, 'T-26', 'HANDOVER_SET',     'CANCELLED'),
  (32, 'T-26', 'SHIPPED',          'CANCELLED'),
  (33, 'T-27', 'ON_HOLD',          'CANCELLED'),
  (34, 'T-27', 'RECEIVED',         'CANCELLED'),
  (35, 'T-27', 'UNDER_TEST',       'CANCELLED');

-- ===================================================================
-- Other enums
-- ===================================================================
DELETE FROM timer WHERE timer_type = 'RECEIPT_APPROVAL_REMINDER';
CREATE TYPE "timer_type_new" AS ENUM ('LAB_DECISION_REMINDER_50', 'LAB_DECISION_REMINDER_90', 'LAB_DECISION_DUE', 'COUNTER_RESPONSE_DUE', 'PAYMENT_REMINDER', 'PAYMENT_DUE', 'DROP_REMINDER', 'DROP_DEADLINE', 'ARRIVAL_WATCH', 'HOLD_DECISION_DUE', 'REPORT_DUE', 'REPORT_APPROVAL_REMINDER', 'DISPUTE_WINDOW_END', 'PAYMENT_RECONCILE');
DROP FUNCTION cancel_timers(text, uuid, timer_type[]);
ALTER TABLE "timer" ALTER COLUMN "timer_type" TYPE "timer_type_new" USING replace("timer_type"::text, 'NO_SHOW_DUE', 'ARRIVAL_WATCH')::"timer_type_new";
DROP TYPE "timer_type";
ALTER TYPE "timer_type_new" RENAME TO "timer_type";
CREATE FUNCTION cancel_timers(p_aggregate_type text, p_aggregate_id uuid, p_types timer_type[] DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE timer SET status = 'CANCELLED', lock_version = lock_version + 1
   WHERE aggregate_type = p_aggregate_type AND aggregate_id = p_aggregate_id
     AND status = 'PENDING' AND (p_types IS NULL OR timer_type = ANY (p_types));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$$;
REVOKE ALL ON FUNCTION cancel_timers(text, uuid, timer_type[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cancel_timers(text, uuid, timer_type[]) TO app_rw, app_worker;
ALTER TYPE "file_purpose" RENAME VALUE 'RECEIPT_PHOTO' TO 'INTAKE_PHOTO';
ALTER TYPE "file_purpose" ADD VALUE 'DISPATCH_PHOTO' AFTER 'INTAKE_PHOTO';
-- A database that still holds scan or label events cannot be converted: their meaning has no new name.
CREATE TYPE "custody_event_type_new" AS ENUM ('REPORT_BOUND', 'SLIPS_PRINTED', 'DISPATCHED', 'INTAKE_ACCEPTED', 'INTAKE_ON_HOLD', 'INTAKE_REJECTED', 'CONSENT_GIVEN');
ALTER TABLE "custody_event" ALTER COLUMN "event_type" TYPE "custody_event_type_new" USING "event_type"::text::"custody_event_type_new";
DROP TYPE "custody_event_type";
ALTER TYPE "custody_event_type_new" RENAME TO "custody_event_type";

CREATE TYPE "hazard_class" AS ENUM ('NONE', 'FLAMMABLE', 'CORROSIVE', 'TOXIC', 'OTHER');
CREATE TYPE "retention_preference" AS ENUM ('RETURN', 'RETAIN', 'DISPOSE');
CREATE TYPE "sample_status" AS ENUM ('EXPECTED', 'RECEIVED', 'MISSING', 'IN_TEST', 'RETURNED', 'DISPOSED');
CREATE TYPE "dispatch_mode" AS ENUM ('IN_PERSON', 'COURIER');
CREATE TYPE "intake_outcome" AS ENUM ('ACCEPTED', 'AWAITING_CONSENT', 'ACCEPTED_WITH_DEVIATION', 'REPLACEMENT_REQUESTED', 'REJECTED', 'CANCELLED');
CREATE TYPE "booking_flag_type" AS ENUM ('NOT_ARRIVED', 'PAYOUT_HOLD', 'ACCREDITATION_LAPSED');
CREATE TYPE "accreditation_event_type" AS ENUM ('GRANTED', 'RENEWED', 'EXPIRED', 'SUSPENDED', 'WITHDRAWN', 'SCOPE_REDUCED');

-- ===================================================================
-- Columns on existing tables
-- ===================================================================
ALTER TABLE "booking"
  ADD COLUMN "conformity_required" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "decision_rule" TEXT,
  ADD COLUMN "special_instructions" TEXT;
ALTER TABLE "counter_offer" ADD COLUMN "per_line_price" JSONB;
ALTER TABLE "counter_offer" DROP CONSTRAINT "ck_counter_offer_meaningful";
ALTER TABLE "counter_offer" ADD CONSTRAINT "ck_counter_offer_meaningful" -- C-29
  CHECK ("proposed_slot_id" IS NOT NULL OR "proposed_drop_date" IS NOT NULL
      OR "per_line_quantity" IS NOT NULL OR "per_line_price" IS NOT NULL OR "extra_quantity_notes" IS NOT NULL);
ALTER TABLE "lab_site" ADD COLUMN "missed_sla_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "organisation_private"
  ADD COLUMN "default_customer_site_id" UUID,
  ADD COLUMN "report_recipients" JSONB;

-- The person who prepared a report and the authorised signatory who released it. One lab user may be both.
ALTER TABLE "report_version" RENAME COLUMN "maker_user_id" TO "prepared_by_user_id";
ALTER TABLE "report_version" RENAME COLUMN "checker_user_id" TO "signed_by_user_id";
ALTER TABLE "report_version" RENAME CONSTRAINT "report_version_maker_user_id_fkey" TO "report_version_prepared_by_user_id_fkey";
ALTER TABLE "report_version" RENAME CONSTRAINT "report_version_checker_user_id_fkey" TO "report_version_signed_by_user_id_fkey";
ALTER TABLE "report_version"
  ADD COLUMN "bound_sample_id" UUID,
  ADD COLUMN "review_checklist" JSONB;
ALTER TABLE "report_version" DROP CONSTRAINT "ck_report_version_state";
ALTER TABLE "report_version" ADD CONSTRAINT "ck_report_version_state" -- C-55
  CHECK (("status" = 'DRAFT' OR ("issue_date" IS NOT NULL AND "original_file_id" IS NOT NULL
            AND "original_sha256" IS NOT NULL AND "bound_sample_id" IS NOT NULL
            AND "bind_event_id" IS NOT NULL AND "submitted_at" IS NOT NULL
            AND "verification_code" IS NOT NULL AND "signing_key_id" IS NOT NULL))
     AND ("status" <> 'RETURNED' OR "review_comments" IS NOT NULL)
     AND ("status" NOT IN ('RELEASED', 'SUPERSEDED') OR ("signed_by_user_id" IS NOT NULL
            AND "review_checklist" IS NOT NULL AND "decided_at" IS NOT NULL AND "released_at" IS NOT NULL
            AND "stamped_file_id" IS NOT NULL AND "stamped_sha256" IS NOT NULL))
     AND (NOT "is_amendment" OR "amendment_reason" IS NOT NULL));

-- ===================================================================
-- New tables
-- ===================================================================
CREATE TABLE "booking_flag" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "customer_org_id" UUID NOT NULL,
    "lab_org_id" UUID NOT NULL,
    "flag_type" "booking_flag_type" NOT NULL,
    "dispute_id" UUID,
    "notes" TEXT,
    "placed_by_user_id" UUID,
    "placed_at" TIMESTAMPTZ(6) NOT NULL,
    "released_by_user_id" UUID,
    "released_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_user_id" UUID,
    "lock_version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "booking_flag_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sample" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "customer_org_id" UUID NOT NULL,
    "lab_org_id" UUID NOT NULL,
    "seq_no" INTEGER NOT NULL,
    "sample_ref" VARCHAR(40) NOT NULL,
    "item_name" VARCHAR(200) NOT NULL,
    "material_grade" VARCHAR(100),
    "batch_no" VARCHAR(100) NOT NULL,
    "quantity_text" VARCHAR(100) NOT NULL,
    "container" VARCHAR(200),
    "hazard_class" "hazard_class" NOT NULL,
    "retention_preference" "retention_preference" NOT NULL DEFAULT 'DISPOSE',
    "lab_sample_id" VARCHAR(60),
    "condition" VARCHAR(500),
    "status" "sample_status" NOT NULL DEFAULT 'EXPECTED',
    "received_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_user_id" UUID,
    "lock_version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "sample_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "dispatch" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "customer_org_id" UUID NOT NULL,
    "lab_org_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "mode" "dispatch_mode" NOT NULL,
    "courier_name" VARCHAR(120),
    "awb_no" VARCHAR(60),
    "dispatched_at" TIMESTAMPTZ(6) NOT NULL,
    "expected_arrival" DATE NOT NULL,
    "confirmed_sample_count" INTEGER NOT NULL,
    "confirmed_batch_no" VARCHAR(100) NOT NULL,
    "photo_file_id" UUID,
    "recorded_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_user_id" UUID,

    CONSTRAINT "dispatch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "intake" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "customer_org_id" UUID NOT NULL,
    "lab_org_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "received_by_user_id" UUID NOT NULL,
    "slip_ref_seen" VARCHAR(40),
    "observed_batch_no" VARCHAR(100),
    "actual_sample_count" INTEGER NOT NULL,
    "seal_intact" BOOLEAN NOT NULL,
    "quantity_sufficient" BOOLEAN NOT NULL,
    "container_correct" BOOLEAN NOT NULL,
    "label_legible" BOOLEAN NOT NULL,
    "condition_ok" BOOLEAN NOT NULL,
    "temperature_reading" VARCHAR(40),
    "outcome" "intake_outcome" NOT NULL,
    "reason_node_id" UUID,
    "deviation_notes" TEXT,
    "consent_due_at" TIMESTAMPTZ(6),
    "consent_decision" "hold_decision",
    "consent_by_user_id" UUID,
    "consent_at" TIMESTAMPTZ(6),
    "escalated_at" TIMESTAMPTZ(6),
    "ops_confirmed_by_user_id" UUID,
    "client_request_id" VARCHAR(64),
    "lab_sample_ids" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_user_id" UUID,
    "lock_version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "intake_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sample_lab_id" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "customer_org_id" UUID NOT NULL,
    "lab_org_id" UUID NOT NULL,
    "sample_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "lab_sample_id" VARCHAR(60) NOT NULL,
    "reason" TEXT,
    "assigned_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_user_id" UUID,

    CONSTRAINT "sample_lab_id_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "consent" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "document_code" VARCHAR(60) NOT NULL,
    "document_version" VARCHAR(20) NOT NULL,
    "accepted_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_user_id" UUID,

    CONSTRAINT "consent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accreditation_event" (
    "id" UUID NOT NULL,
    "accreditation_id" UUID NOT NULL,
    "event_type" "accreditation_event_type" NOT NULL,
    "occurred_on" DATE NOT NULL,
    "details" JSONB,
    "source_ref" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_user_id" UUID,

    CONSTRAINT "accreditation_event_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "test_package" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "lab_site_id" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "price_paise" BIGINT NOT NULL,
    "status" "md_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_user_id" UUID,
    "lock_version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "test_package_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "test_package_line" (
    "id" UUID NOT NULL,
    "test_package_id" UUID NOT NULL,
    "scope_line_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_user_id" UUID,

    CONSTRAINT "test_package_line_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "booking_flag_booking_id_idx" ON "booking_flag"("booking_id");
CREATE UNIQUE INDEX "uq_booking_flag_open" ON "booking_flag"("booking_id", "flag_type") WHERE ("released_at" IS NULL);
CREATE UNIQUE INDEX "sample_booking_id_seq_no_key" ON "sample"("booking_id", "seq_no");
CREATE UNIQUE INDEX "sample_sample_ref_key" ON "sample"("sample_ref");
CREATE UNIQUE INDEX "sample_id_booking_id_key" ON "sample"("id", "booking_id");
CREATE UNIQUE INDEX "dispatch_booking_id_version_no_key" ON "dispatch"("booking_id", "version_no");
CREATE UNIQUE INDEX "intake_booking_id_version_no_key" ON "intake"("booking_id", "version_no");
CREATE UNIQUE INDEX "intake_booking_id_client_request_id_key" ON "intake"("booking_id", "client_request_id");
CREATE UNIQUE INDEX "uq_intake_awaiting_consent" ON "intake"("booking_id") WHERE ((outcome = 'AWAITING_CONSENT'::intake_outcome) AND (consent_decision IS NULL));
CREATE UNIQUE INDEX "sample_lab_id_sample_id_version_no_key" ON "sample_lab_id"("sample_id", "version_no");
CREATE UNIQUE INDEX "consent_user_id_document_code_document_version_key" ON "consent"("user_id", "document_code", "document_version");
CREATE INDEX "accreditation_event_accreditation_id_occurred_on_idx" ON "accreditation_event"("accreditation_id", "occurred_on");
CREATE INDEX "test_package_lab_site_id_status_idx" ON "test_package"("lab_site_id", "status");
CREATE UNIQUE INDEX "test_package_line_test_package_id_scope_line_id_key" ON "test_package_line"("test_package_id", "scope_line_id");

ALTER TABLE "booking_flag" ADD CONSTRAINT "booking_flag_dispute_id_fkey" FOREIGN KEY ("dispute_id") REFERENCES "dispute"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "booking_flag" ADD CONSTRAINT "booking_flag_placed_by_user_id_fkey" FOREIGN KEY ("placed_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "booking_flag" ADD CONSTRAINT "booking_flag_released_by_user_id_fkey" FOREIGN KEY ("released_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "booking_flag" ADD CONSTRAINT "booking_flag_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "booking_flag" ADD CONSTRAINT "booking_flag_booking_id_customer_org_id_lab_org_id_fkey" FOREIGN KEY ("booking_id", "customer_org_id", "lab_org_id") REFERENCES "booking"("id", "customer_org_id", "lab_org_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sample" ADD CONSTRAINT "sample_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sample" ADD CONSTRAINT "sample_booking_id_customer_org_id_lab_org_id_fkey" FOREIGN KEY ("booking_id", "customer_org_id", "lab_org_id") REFERENCES "booking"("id", "customer_org_id", "lab_org_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "dispatch" ADD CONSTRAINT "dispatch_photo_file_id_fkey" FOREIGN KEY ("photo_file_id") REFERENCES "file_object"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "dispatch" ADD CONSTRAINT "dispatch_recorded_by_user_id_fkey" FOREIGN KEY ("recorded_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "dispatch" ADD CONSTRAINT "dispatch_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "dispatch" ADD CONSTRAINT "dispatch_booking_id_customer_org_id_lab_org_id_fkey" FOREIGN KEY ("booking_id", "customer_org_id", "lab_org_id") REFERENCES "booking"("id", "customer_org_id", "lab_org_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "intake" ADD CONSTRAINT "intake_received_by_user_id_fkey" FOREIGN KEY ("received_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "intake" ADD CONSTRAINT "intake_consent_by_user_id_fkey" FOREIGN KEY ("consent_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "intake" ADD CONSTRAINT "intake_ops_confirmed_by_user_id_fkey" FOREIGN KEY ("ops_confirmed_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "intake" ADD CONSTRAINT "intake_reason_node_id_fkey" FOREIGN KEY ("reason_node_id") REFERENCES "md_node"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "intake" ADD CONSTRAINT "intake_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "intake" ADD CONSTRAINT "intake_booking_id_customer_org_id_lab_org_id_fkey" FOREIGN KEY ("booking_id", "customer_org_id", "lab_org_id") REFERENCES "booking"("id", "customer_org_id", "lab_org_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sample_lab_id" ADD CONSTRAINT "sample_lab_id_sample_id_booking_id_fkey" FOREIGN KEY ("sample_id", "booking_id") REFERENCES "sample"("id", "booking_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sample_lab_id" ADD CONSTRAINT "sample_lab_id_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sample_lab_id" ADD CONSTRAINT "sample_lab_id_booking_id_customer_org_id_lab_org_id_fkey" FOREIGN KEY ("booking_id", "customer_org_id", "lab_org_id") REFERENCES "booking"("id", "customer_org_id", "lab_org_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "organisation_private" ADD CONSTRAINT "organisation_private_default_customer_site_id_fkey" FOREIGN KEY ("default_customer_site_id") REFERENCES "customer_site"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "consent" ADD CONSTRAINT "consent_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "consent" ADD CONSTRAINT "consent_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "accreditation_event" ADD CONSTRAINT "accreditation_event_accreditation_id_fkey" FOREIGN KEY ("accreditation_id") REFERENCES "accreditation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "accreditation_event" ADD CONSTRAINT "accreditation_event_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "test_package" ADD CONSTRAINT "test_package_lab_site_id_organisation_id_fkey" FOREIGN KEY ("lab_site_id", "organisation_id") REFERENCES "lab_site"("id", "organisation_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "test_package" ADD CONSTRAINT "test_package_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "test_package" ADD CONSTRAINT "test_package_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "test_package_line" ADD CONSTRAINT "test_package_line_test_package_id_fkey" FOREIGN KEY ("test_package_id") REFERENCES "test_package"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "test_package_line" ADD CONSTRAINT "test_package_line_scope_line_id_fkey" FOREIGN KEY ("scope_line_id") REFERENCES "scope_line"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "test_package_line" ADD CONSTRAINT "test_package_line_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "report_version" ADD CONSTRAINT "report_version_bound_sample_id_booking_id_fkey" FOREIGN KEY ("bound_sample_id", "booking_id") REFERENCES "sample"("id", "booking_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "sample_lab_id" ADD CONSTRAINT "sample_lab_id_assigned_by_user_id_fkey" FOREIGN KEY ("assigned_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "sample" ADD CONSTRAINT "ck_sample_seq" CHECK ("seq_no" BETWEEN 1 AND 50);
ALTER TABLE "dispatch" ADD CONSTRAINT "ck_dispatch_courier"
  CHECK ("mode" <> 'COURIER' OR ("courier_name" IS NOT NULL AND "awb_no" IS NOT NULL));
ALTER TABLE "intake" ADD CONSTRAINT "ck_intake_state"
  CHECK ("actual_sample_count" >= 0
     AND ("outcome" <> 'ACCEPTED' OR ("seal_intact" AND "quantity_sufficient" AND "container_correct"
            AND "label_legible" AND "condition_ok"))
     AND ("outcome" <> 'AWAITING_CONSENT' OR ("consent_due_at" IS NOT NULL AND "deviation_notes" IS NOT NULL))
     AND ("outcome" <> 'REJECTED' OR "reason_node_id" IS NOT NULL)
     AND (("consent_decision" IS NULL) = ("consent_at" IS NULL)));
ALTER TABLE "test_package" ADD CONSTRAINT "ck_test_package_price" CHECK ("price_paise" >= 0);

-- A booking's samples are written with the request and replaced while it is still REQUESTED.
CREATE FUNCTION trg_sample_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_status booking_status;
  v_frozen text[] := ARRAY['booking_id','seq_no','sample_ref','item_name','material_grade','batch_no','quantity_text',
                           'container','hazard_class','retention_preference'];
  k text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.booking_id IS DISTINCT FROM OLD.booking_id THEN
    RAISE EXCEPTION 'a sample stays with its booking' USING ERRCODE = 'LC003';
  END IF;
  SELECT status INTO v_status FROM booking WHERE id = COALESCE(NEW.booking_id, OLD.booking_id);
  IF v_status = 'REQUESTED' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP IN ('INSERT', 'DELETE') THEN
    RAISE EXCEPTION 'samples cannot be added or removed once the booking is no longer REQUESTED' USING ERRCODE = 'LC003';
  END IF;
  FOREACH k IN ARRAY v_frozen LOOP
    IF (to_jsonb(NEW) -> k) IS DISTINCT FROM (to_jsonb(OLD) -> k) THEN
      RAISE EXCEPTION 'sample.% is frozen once the booking is no longer REQUESTED', k USING ERRCODE = 'LC003';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_sample_guard BEFORE INSERT OR UPDATE OR DELETE ON sample
  FOR EACH ROW EXECUTE FUNCTION trg_sample_guard();

-- What the lab found on arrival never changes; only the customer's answer is filled in.
CREATE FUNCTION trg_intake_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_answer text[] := ARRAY['outcome','consent_decision','consent_by_user_id','consent_at','escalated_at',
                           'ops_confirmed_by_user_id','updated_at','lock_version'];
BEGIN
  IF OLD.consent_decision IS NOT NULL OR OLD.outcome NOT IN ('AWAITING_CONSENT') THEN
    RAISE EXCEPTION 'a decided intake cannot be changed' USING ERRCODE = 'LC003';
  END IF;
  IF (to_jsonb(NEW) - v_answer) IS DISTINCT FROM (to_jsonb(OLD) - v_answer) THEN
    RAISE EXCEPTION 'what the lab recorded at intake cannot be changed' USING ERRCODE = 'LC003';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_intake_frozen BEFORE UPDATE ON intake FOR EACH ROW EXECUTE FUNCTION trg_intake_frozen();
CREATE TRIGGER trg_assert_md_node BEFORE INSERT OR UPDATE OF reason_node_id ON intake FOR EACH ROW EXECUTE FUNCTION trg_assert_md_node(
  'reason_node_id', 'HOLD_REASON', '');

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sample','intake','booking_flag','test_package','test_package_line'] LOOP
    EXECUTE format('CREATE TRIGGER trg_set_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at()', t);
  END LOOP;
  -- append-only (C-25)
  FOREACH t IN ARRAY ARRAY['dispatch','sample_lab_id','accreditation_event','consent'] LOOP
    EXECUTE format('CREATE TRIGGER trg_append_only BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_append_only()', t);
    EXECUTE format('CREATE TRIGGER trg_append_only_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION trg_append_only()', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO app_rw, app_worker', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['intake','booking_flag','test_package','test_package_line'] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_rw, app_worker', t);
  END LOOP;
  GRANT SELECT, INSERT, UPDATE, DELETE ON sample TO app_rw, app_worker;
  -- both parties of the booking
  FOREACH t IN ARRAY ARRAY['sample','dispatch','intake','sample_lab_id'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_parties ON %I USING (app_is_party(customer_org_id, lab_org_id)) WITH CHECK (app_is_party(customer_org_id, lab_org_id))', t);
  END LOOP;
END
$$;

-- Flags are placed by the platform or a system job; both parties may read them, and an intake may
-- end the arrival flag.
ALTER TABLE booking_flag ENABLE ROW LEVEL SECURITY;
CREATE POLICY party_read ON booking_flag FOR SELECT USING (app_is_party(customer_org_id, lab_org_id));
CREATE POLICY flag_insert ON booking_flag FOR INSERT
  WITH CHECK (app_is_privileged()
           OR (flag_type = 'NOT_ARRIVED' AND app_is_party(customer_org_id, lab_org_id)));
CREATE POLICY flag_update ON booking_flag FOR UPDATE
  USING (app_is_privileged()
      OR (flag_type = 'NOT_ARRIVED' AND app_is_party(customer_org_id, lab_org_id)))
  WITH CHECK (app_is_privileged()
           OR (flag_type = 'NOT_ARRIVED' AND app_is_party(customer_org_id, lab_org_id)));

ALTER TABLE consent ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_user ON consent
  USING (app_is_privileged() OR user_id = app_user_id()) WITH CHECK (app_is_system() OR user_id = app_user_id());

-- A lab's bundles are public like its scope; only the lab (or the platform) changes them.
ALTER TABLE test_package ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_read ON test_package FOR SELECT USING (true);
CREATE POLICY lab_insert ON test_package FOR INSERT WITH CHECK (app_is_org(organisation_id));
CREATE POLICY lab_update ON test_package FOR UPDATE USING (app_is_org(organisation_id)) WITH CHECK (app_is_org(organisation_id));
ALTER TABLE test_package_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_read ON test_package_line FOR SELECT USING (true);
CREATE POLICY lab_insert ON test_package_line FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM test_package p JOIN scope_line s ON s.id = scope_line_id AND s.lab_site_id = p.lab_site_id
                       WHERE p.id = test_package_id AND app_is_org(p.organisation_id)));
CREATE POLICY lab_update ON test_package_line FOR UPDATE
  USING (EXISTS (SELECT 1 FROM test_package p WHERE p.id = test_package_id AND app_is_org(p.organisation_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM test_package p JOIN scope_line s ON s.id = scope_line_id AND s.lab_site_id = p.lab_site_id
                       WHERE p.id = test_package_id AND app_is_org(p.organisation_id)));

-- Accreditation changes are public facts; only the platform records them.
ALTER TABLE accreditation_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_read ON accreditation_event FOR SELECT USING (true);
CREATE POLICY platform_write ON accreditation_event FOR INSERT WITH CHECK (app_is_privileged());
