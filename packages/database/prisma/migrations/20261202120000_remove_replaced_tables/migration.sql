-- The last step of the marketplace revamp: the tables that nothing reads or writes any more. What
-- has a new home is copied first. Old scans, labels, receipts and request forms have
-- none: their bookings would need the new samples and intakes, and no environment holds any.

UPDATE organisation_private o SET default_customer_site_id = s.default_customer_site_id,
       report_recipients = s.report_recipients
  FROM customer_settings s WHERE s.organisation_id = o.organisation_id;

-- The published price of a test moves to the test.
UPDATE scope_line l
   SET price_paise = i.price_paise, sample_prep_paise = i.sample_prep_paise, gst_rate_bp = i.gst_rate_bp,
       sample_qty = i.sample_qty, sample_unit_node_id = i.sample_unit_node_id,
       packaging_instructions = i.packaging_instructions, tat_days = i.tat_days, is_available = i.is_available
  FROM price_item i JOIN price_list p ON p.id = i.price_list_id
 WHERE i.scope_line_id = l.id AND p.status = 'PUBLISHED' AND l.price_paise IS NULL;

INSERT INTO booking_flag (id, booking_id, customer_org_id, lab_org_id, flag_type, dispute_id, notes,
                          placed_by_user_id, placed_at, released_by_user_id, released_at, created_by_user_id)
SELECT id, booking_id, customer_org_id, lab_org_id, 'PAYOUT_HOLD',
       dispute_id, notes, placed_by_user_id, placed_at, released_by_user_id, released_at, created_by_user_id
  FROM payout_hold h
 WHERE h.released_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM booking_flag f
                    WHERE f.booking_id = h.booking_id AND f.flag_type = 'PAYOUT_HOLD' AND f.released_at IS NULL);

INSERT INTO file_link (id, file_id, entity_type, entity_id, role, created_by_user_id)
SELECT id, file_id, 'dispute', dispute_id, 'evidence', created_by_user_id FROM dispute_evidence;

UPDATE lab_site s SET missed_sla_count = s.missed_sla_count + p.strikes
  FROM (SELECT lab_site_id, count(*)::int AS strikes FROM lab_penalty GROUP BY lab_site_id) p
 WHERE p.lab_site_id = s.id;

-- The ledger entry carries its account. It is append-only, so the trigger is off while it is filled.
ALTER TABLE "ledger_entry" ADD COLUMN "account_code" VARCHAR(40), ADD COLUMN "party_org_id" UUID;
ALTER TABLE "ledger_entry" DISABLE TRIGGER trg_append_only;
UPDATE ledger_entry e SET account_code = a.code, party_org_id = a.party_org_id
  FROM ledger_account a WHERE a.id = e.account_id;
ALTER TABLE "ledger_entry" ENABLE TRIGGER trg_append_only;
ALTER TABLE "ledger_entry" ALTER COLUMN "account_code" SET NOT NULL;

ALTER TABLE "accreditation" DROP CONSTRAINT "accreditation_accreditation_body_id_fkey";
ALTER TABLE "accreditation" DROP CONSTRAINT "accreditation_standard_id_fkey";
ALTER TABLE "accreditation_body" DROP CONSTRAINT "accreditation_body_created_by_user_id_fkey";
ALTER TABLE "accreditation_standard" DROP CONSTRAINT "accreditation_standard_created_by_user_id_fkey";
ALTER TABLE "accreditation_version" DROP CONSTRAINT "accreditation_version_accreditation_id_fkey";
ALTER TABLE "accreditation_version" DROP CONSTRAINT "accreditation_version_change_set_id_fkey";
ALTER TABLE "accreditation_version" DROP CONSTRAINT "accreditation_version_created_by_user_id_fkey";
ALTER TABLE "booking" DROP CONSTRAINT "booking_price_list_id_lab_site_id_fkey";
ALTER TABLE "booking_line" DROP CONSTRAINT "booking_line_price_item_id_fkey";
ALTER TABLE "booking_line" DROP CONSTRAINT "booking_line_scope_line_version_id_scope_line_id_fkey";
ALTER TABLE "custody_event" DROP CONSTRAINT "custody_event_package_id_fkey";
ALTER TABLE "customer_settings" DROP CONSTRAINT "customer_settings_created_by_user_id_fkey";
ALTER TABLE "customer_settings" DROP CONSTRAINT "customer_settings_default_customer_site_id_fkey";
ALTER TABLE "customer_settings" DROP CONSTRAINT "customer_settings_organisation_id_fkey";
ALTER TABLE "dispute_evidence" DROP CONSTRAINT "dispute_evidence_created_by_user_id_fkey";
ALTER TABLE "dispute_evidence" DROP CONSTRAINT "dispute_evidence_dispute_id_customer_org_id_lab_org_id_fkey";
ALTER TABLE "dispute_evidence" DROP CONSTRAINT "dispute_evidence_file_id_fkey";
ALTER TABLE "dispute_evidence" DROP CONSTRAINT "dispute_evidence_submitted_by_user_id_fkey";
ALTER TABLE "hold_case" DROP CONSTRAINT "hold_case_booking_id_customer_org_id_lab_org_id_fkey";
ALTER TABLE "hold_case" DROP CONSTRAINT "hold_case_created_by_user_id_fkey";
ALTER TABLE "hold_case" DROP CONSTRAINT "hold_case_decided_by_user_id_fkey";
ALTER TABLE "hold_case" DROP CONSTRAINT "hold_case_reason_node_id_fkey";
ALTER TABLE "hold_case" DROP CONSTRAINT "hold_case_receipt_record_id_booking_id_fkey";
ALTER TABLE "import_job" DROP CONSTRAINT "import_job_change_set_id_fkey";
ALTER TABLE "import_job" DROP CONSTRAINT "import_job_mapping_template_id_fkey";
ALTER TABLE "import_job" DROP CONSTRAINT "import_job_price_list_id_fkey";
ALTER TABLE "import_mapping_template" DROP CONSTRAINT "import_mapping_template_created_by_user_id_fkey";
ALTER TABLE "import_mapping_template" DROP CONSTRAINT "import_mapping_template_owner_org_id_fkey";
ALTER TABLE "invitation_site" DROP CONSTRAINT "invitation_site_created_by_user_id_fkey";
ALTER TABLE "invitation_site" DROP CONSTRAINT "invitation_site_invitation_id_fkey";
ALTER TABLE "invitation_site" DROP CONSTRAINT "invitation_site_lab_site_id_fkey";
ALTER TABLE "lab_penalty" DROP CONSTRAINT "lab_penalty_booking_id_fkey";
ALTER TABLE "lab_penalty" DROP CONSTRAINT "lab_penalty_created_by_user_id_fkey";
ALTER TABLE "lab_penalty" DROP CONSTRAINT "lab_penalty_lab_org_id_fkey";
ALTER TABLE "lab_penalty" DROP CONSTRAINT "lab_penalty_lab_site_id_fkey";
ALTER TABLE "lab_penalty" DROP CONSTRAINT "lab_penalty_recorded_by_user_id_fkey";
ALTER TABLE "lab_site_version" DROP CONSTRAINT "lab_site_version_change_set_id_fkey";
ALTER TABLE "lab_site_version" DROP CONSTRAINT "lab_site_version_created_by_user_id_fkey";
ALTER TABLE "lab_site_version" DROP CONSTRAINT "lab_site_version_lab_site_id_fkey";
ALTER TABLE "label_print" DROP CONSTRAINT "label_print_approved_by_user_id_fkey";
ALTER TABLE "label_print" DROP CONSTRAINT "label_print_booking_id_customer_org_id_lab_org_id_fkey";
ALTER TABLE "label_print" DROP CONSTRAINT "label_print_created_by_user_id_fkey";
ALTER TABLE "label_print" DROP CONSTRAINT "label_print_file_id_fkey";
ALTER TABLE "label_print" DROP CONSTRAINT "label_print_package_id_fkey";
ALTER TABLE "label_print" DROP CONSTRAINT "label_print_printed_by_user_id_fkey";
ALTER TABLE "ledger_account" DROP CONSTRAINT "ledger_account_created_by_user_id_fkey";
ALTER TABLE "ledger_account" DROP CONSTRAINT "ledger_account_party_org_id_fkey";
ALTER TABLE "ledger_entry" DROP CONSTRAINT "ledger_entry_account_id_fkey";
ALTER TABLE "md_attribute_definition" DROP CONSTRAINT "md_attribute_definition_created_by_user_id_fkey";
ALTER TABLE "md_attribute_definition" DROP CONSTRAINT "md_attribute_definition_node_type_id_fkey";
ALTER TABLE "md_change_item" DROP CONSTRAINT "md_change_item_change_set_id_fkey";
ALTER TABLE "md_change_item" DROP CONSTRAINT "md_change_item_created_by_user_id_fkey";
ALTER TABLE "md_change_item" DROP CONSTRAINT "md_change_item_import_row_id_fkey";
ALTER TABLE "md_change_set" DROP CONSTRAINT "md_change_set_approved_by_user_id_fkey";
ALTER TABLE "md_change_set" DROP CONSTRAINT "md_change_set_created_by_user_id_fkey";
ALTER TABLE "md_change_set" DROP CONSTRAINT "md_change_set_import_job_id_fkey";
ALTER TABLE "md_change_set" DROP CONSTRAINT "md_change_set_prepared_by_user_id_fkey";
ALTER TABLE "md_change_set" DROP CONSTRAINT "md_change_set_proposed_by_org_id_fkey";
ALTER TABLE "md_node_version" DROP CONSTRAINT "md_node_version_change_set_id_fkey";
ALTER TABLE "md_node_version" DROP CONSTRAINT "md_node_version_created_by_user_id_fkey";
ALTER TABLE "md_node_version" DROP CONSTRAINT "md_node_version_node_id_fkey";
ALTER TABLE "mfa_factor" DROP CONSTRAINT "mfa_factor_created_by_user_id_fkey";
ALTER TABLE "mfa_factor" DROP CONSTRAINT "mfa_factor_user_id_fkey";
ALTER TABLE "mfa_recovery_code" DROP CONSTRAINT "mfa_recovery_code_created_by_user_id_fkey";
ALTER TABLE "mfa_recovery_code" DROP CONSTRAINT "mfa_recovery_code_user_id_fkey";
ALTER TABLE "organisation_version" DROP CONSTRAINT "organisation_version_change_set_id_fkey";
ALTER TABLE "organisation_version" DROP CONSTRAINT "organisation_version_created_by_user_id_fkey";
ALTER TABLE "organisation_version" DROP CONSTRAINT "organisation_version_organisation_id_fkey";
ALTER TABLE "package" DROP CONSTRAINT "package_booking_id_customer_org_id_lab_org_id_fkey";
ALTER TABLE "package" DROP CONSTRAINT "package_created_by_user_id_fkey";
ALTER TABLE "package" DROP CONSTRAINT "package_signing_key_id_fkey";
ALTER TABLE "payout_hold" DROP CONSTRAINT "payout_hold_booking_id_customer_org_id_lab_org_id_fkey";
ALTER TABLE "payout_hold" DROP CONSTRAINT "payout_hold_created_by_user_id_fkey";
ALTER TABLE "payout_hold" DROP CONSTRAINT "payout_hold_dispute_id_fkey";
ALTER TABLE "payout_hold" DROP CONSTRAINT "payout_hold_placed_by_user_id_fkey";
ALTER TABLE "payout_hold" DROP CONSTRAINT "payout_hold_released_by_user_id_fkey";
ALTER TABLE "price_item" DROP CONSTRAINT "price_item_created_by_user_id_fkey";
ALTER TABLE "price_item" DROP CONSTRAINT "price_item_price_list_id_organisation_id_fkey";
ALTER TABLE "price_item" DROP CONSTRAINT "price_item_sample_unit_node_id_fkey";
ALTER TABLE "price_item" DROP CONSTRAINT "price_item_scope_line_id_fkey";
ALTER TABLE "price_list" DROP CONSTRAINT "price_list_created_by_user_id_fkey";
ALTER TABLE "price_list" DROP CONSTRAINT "price_list_import_job_id_fkey";
ALTER TABLE "price_list" DROP CONSTRAINT "price_list_lab_site_id_organisation_id_fkey";
ALTER TABLE "price_list" DROP CONSTRAINT "price_list_published_by_user_id_fkey";
ALTER TABLE "receipt_package" DROP CONSTRAINT "receipt_package_booking_id_customer_org_id_lab_org_id_fkey";
ALTER TABLE "receipt_package" DROP CONSTRAINT "receipt_package_condition_node_id_fkey";
ALTER TABLE "receipt_package" DROP CONSTRAINT "receipt_package_created_by_user_id_fkey";
ALTER TABLE "receipt_package" DROP CONSTRAINT "receipt_package_package_id_booking_id_fkey";
ALTER TABLE "receipt_package" DROP CONSTRAINT "receipt_package_receipt_record_id_booking_id_fkey";
ALTER TABLE "receipt_package" DROP CONSTRAINT "receipt_package_scan_event_id_fkey";
ALTER TABLE "receipt_record" DROP CONSTRAINT "receipt_record_booking_id_customer_org_id_lab_org_id_fkey";
ALTER TABLE "receipt_record" DROP CONSTRAINT "receipt_record_checker_user_id_fkey";
ALTER TABLE "receipt_record" DROP CONSTRAINT "receipt_record_condition_node_id_fkey";
ALTER TABLE "receipt_record" DROP CONSTRAINT "receipt_record_created_by_user_id_fkey";
ALTER TABLE "receipt_record" DROP CONSTRAINT "receipt_record_maker_user_id_fkey";
ALTER TABLE "report_version" DROP CONSTRAINT "report_version_bound_package_id_booking_id_fkey";
ALTER TABLE "scope_line_version" DROP CONSTRAINT "scope_line_version_change_set_id_fkey";
ALTER TABLE "scope_line_version" DROP CONSTRAINT "scope_line_version_created_by_user_id_fkey";
ALTER TABLE "scope_line_version" DROP CONSTRAINT "scope_line_version_scope_line_id_fkey";
ALTER TABLE "search_synonym_version" DROP CONSTRAINT "search_synonym_version_change_set_id_fkey";
ALTER TABLE "search_synonym_version" DROP CONSTRAINT "search_synonym_version_created_by_user_id_fkey";
ALTER TABLE "search_synonym_version" DROP CONSTRAINT "search_synonym_version_search_synonym_id_fkey";
ALTER TABLE "trf" DROP CONSTRAINT "trf_booking_id_customer_org_id_lab_org_id_fkey";
ALTER TABLE "trf" DROP CONSTRAINT "trf_created_by_user_id_fkey";
ALTER TABLE "trf" DROP CONSTRAINT "trf_submitted_by_user_id_fkey";
DROP INDEX "accreditation_accreditation_body_id_certificate_no_key";
DROP INDEX "custody_event_package_id_idx";
DROP INDEX "ledger_entry_account_id_journal_id_idx";
ALTER TABLE "accreditation" DROP COLUMN "accreditation_body_id",
DROP COLUMN "current_version_no",
DROP COLUMN "standard_id";
ALTER TABLE "app_user" DROP COLUMN "mfa_enrolled_at";
ALTER TABLE "booking" DROP COLUMN "current_trf_version",
DROP COLUMN "declared_package_count",
DROP COLUMN "price_list_id";
ALTER TABLE "booking_line" DROP COLUMN "price_item_id",
DROP COLUMN "scope_line_version_id";
ALTER TABLE "custody_event" DROP COLUMN "package_id";
ALTER TABLE "import_job" DROP COLUMN "change_set_id",
DROP COLUMN "mapping_template_id",
DROP COLUMN "mapping_template_version",
DROP COLUMN "price_list_id";
ALTER TABLE "lab_site" DROP COLUMN "current_version_no";
ALTER TABLE "ledger_entry" DROP COLUMN "account_id";
ALTER TABLE "md_node" DROP COLUMN "current_version_no";
ALTER TABLE "organisation" DROP COLUMN "current_version_no";
ALTER TABLE "report_version" DROP COLUMN "bound_package_id",
DROP COLUMN "checker_mfa_at";
ALTER TABLE "scope_line" DROP COLUMN "current_version_no";
ALTER TABLE "search_synonym" DROP COLUMN "current_version_no";
ALTER TABLE "user_session" DROP COLUMN "mfa_verified_at";
DROP TABLE "accreditation_body";
DROP TABLE "accreditation_standard";
DROP TABLE "accreditation_version";
DROP TABLE "customer_settings";
DROP TABLE "dispute_evidence";
DROP TABLE "hold_case";
DROP TABLE "import_mapping_template";
DROP TABLE "invitation_site";
DROP TABLE "lab_penalty";
DROP TABLE "lab_site_version";
DROP TABLE "label_print";
DROP TABLE "ledger_account";
DROP TABLE "md_attribute_definition";
DROP TABLE "md_change_item";
DROP TABLE "md_change_set";
DROP TABLE "md_node_version";
DROP TABLE "mfa_factor";
DROP TABLE "mfa_recovery_code";
DROP TABLE "organisation_version";
DROP TABLE "package";
DROP TABLE "payout_hold";
DROP TABLE "price_item";
DROP TABLE "price_list";
DROP TABLE "receipt_package";
DROP TABLE "receipt_record";
DROP TABLE "scope_line_version";
DROP TABLE "search_synonym_version";
DROP TABLE "trf";
DROP TABLE "verification_event";
DROP TYPE "change_operation";
DROP TYPE "change_set_status";
DROP TYPE "change_source";
DROP TYPE "hold_status";
DROP TYPE "import_source_format";
DROP TYPE "ledger_normal_balance";
DROP TYPE "md_data_type";
DROP TYPE "md_target_type";
DROP TYPE "mfa_factor_type";
DROP TYPE "package_status";
DROP TYPE "payout_hold_reason";
DROP TYPE "price_list_status";
DROP TYPE "receipt_decision";
DROP TYPE "validation_status";
DROP TYPE "verification_result";
CREATE UNIQUE INDEX "accreditation_certificate_no_key" ON "accreditation"("certificate_no");
CREATE INDEX "ledger_entry_account_code_party_org_id_idx" ON "ledger_entry"("account_code", "party_org_id");
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_party_org_id_fkey" FOREIGN KEY ("party_org_id") REFERENCES "organisation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- `declared_package_count` took this check with it: the rest of it stays.
ALTER TABLE "booking" ADD CONSTRAINT "ck_booking_state"
  CHECK (("status" <> 'CANCELLED' OR ("cancellation_code_node_id" IS NOT NULL AND "cancelled_by_party" IS NOT NULL))
     AND ("status" <> 'REJECTED' OR "rejection_reason_node_id" IS NOT NULL)
     AND ("frozen_at" IS NULL OR "frozen_reason" IS NOT NULL)
     AND "currency" = 'INR');

-- The trigger functions of the dropped tables.
DROP FUNCTION trg_price_list_immutable();
DROP FUNCTION trg_price_item_guard();
DROP FUNCTION trg_receipt_record_frozen();
DROP FUNCTION trg_invitation_site_same_org();
