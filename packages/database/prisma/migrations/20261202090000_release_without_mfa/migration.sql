-- Sign-in is by one-time code only, so releasing a report no longer records a fresh MFA time.
-- `ck_report_version_state` (C-55) is replaced without `checker_mfa_at`; everything else is the same.
ALTER TABLE "report_version" DROP CONSTRAINT "ck_report_version_state";
ALTER TABLE "report_version" ADD CONSTRAINT "ck_report_version_state" -- C-55
  CHECK (("status" = 'DRAFT' OR ("issue_date" IS NOT NULL AND "original_file_id" IS NOT NULL
            AND "original_sha256" IS NOT NULL AND "bound_package_id" IS NOT NULL
            AND "bind_event_id" IS NOT NULL AND "submitted_at" IS NOT NULL
            AND "verification_code" IS NOT NULL AND "signing_key_id" IS NOT NULL))
     AND ("status" <> 'RETURNED' OR "review_comments" IS NOT NULL)
     AND ("status" NOT IN ('RELEASED', 'SUPERSEDED') OR ("checker_user_id" IS NOT NULL
            AND "decided_at" IS NOT NULL AND "released_at" IS NOT NULL
            AND "stamped_file_id" IS NOT NULL AND "stamped_sha256" IS NOT NULL))
     AND (NOT "is_amendment" OR "amendment_reason" IS NOT NULL));
