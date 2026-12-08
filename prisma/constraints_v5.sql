-- Append to the NEW V5 migration after Prisma-generated CREATE TABLE statements.
-- Do not run this twice or against your existing Temple-only migration.
CREATE UNIQUE INDEX trip_one_live_code ON trip_join_codes (trip_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX trip_one_active_admin ON trip_members (trip_id) WHERE role = 'ADMIN' AND status = 'ACTIVE';
-- For V5 HTML parity: one non-null active contact per trip. For shared family numbers,
-- leave additional participant contacts NULL and use private link tokens; do not auto-claim.
CREATE UNIQUE INDEX trip_unique_active_contact ON trip_members (trip_id, contact_phone) WHERE contact_phone IS NOT NULL AND status = 'ACTIVE';
CREATE UNIQUE INDEX expense_one_active_receipt ON expense_receipts (expense_id) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX session_unique_successor ON sessions (replaced_by_id) WHERE replaced_by_id IS NOT NULL;
ALTER TABLE users ADD CONSTRAINT users_phone_e164 CHECK (mobile_number ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE trip_members ADD CONSTRAINT member_phone_e164 CHECK (contact_phone IS NULL OR contact_phone ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE trips ADD CONSTRAINT trip_valid_dates CHECK (end_date >= start_date);
ALTER TABLE trips ADD CONSTRAINT trip_nonnegative_target CHECK (default_target_paise >= 0);
ALTER TABLE trip_members ADD CONSTRAINT member_valid_target CHECK (target_paise >= 0 AND (is_participant OR target_paise = 0));
ALTER TABLE trip_members ADD CONSTRAINT member_admin_has_user CHECK (role <> 'ADMIN' OR user_id IS NOT NULL);
ALTER TABLE collections ADD CONSTRAINT collection_positive CHECK (amount_paise > 0);
ALTER TABLE expenses ADD CONSTRAINT expense_positive CHECK (amount_paise > 0);
ALTER TABLE expenses ADD CONSTRAINT expense_valid_payer CHECK ((funding_source = 'GROUP_FUNDS' AND payer_member_id IS NULL) OR (funding_source = 'MEMBER_FUNDS' AND payer_member_id IS NOT NULL));
ALTER TABLE expense_receipts ADD CONSTRAINT receipt_positive_size CHECK (size_bytes > 0);
ALTER TABLE settlement_runs ADD CONSTRAINT run_totals CHECK (participant_count > 0 AND total_collected_paise >= 0 AND total_expense_paise >= 0 AND group_expense_paise BETWEEN 0 AND total_expense_paise AND cash_before_paise = total_collected_paise - group_expense_paise AND cash_before_paise >= 0);
ALTER TABLE settlements ADD CONSTRAINT settlement_net CHECK (contribution_paise >= 0 AND personal_expense_paise >= 0 AND share_paise >= 0 AND net_paise = contribution_paise::numeric + personal_expense_paise - share_paise);
ALTER TABLE settlement_transactions ADD CONSTRAINT settlement_movement_positive CHECK (amount_paise > 0);
ALTER TABLE otp_challenges ADD CONSTRAINT otp_attempt_range CHECK (attempt_count BETWEEN 0 AND 5 AND expires_at > created_at AND ((status = 'CONSUMED') = (consumed_at IS NOT NULL)));
ALTER TABLE account_tokens ADD CONSTRAINT token_shape CHECK (expires_at > created_at AND ((purpose = 'REGISTER' AND mobile_number IS NOT NULL AND member_id IS NULL AND user_id IS NULL AND issued_by_user_id IS NULL) OR (purpose = 'LINK_MEMBER' AND member_id IS NOT NULL AND issued_by_user_id IS NOT NULL)));
ALTER TABLE sessions ADD CONSTRAINT session_expiry CHECK (expires_at > created_at);
ALTER TABLE trip_join_codes ADD CONSTRAINT code_expiry CHECK (expires_at IS NULL OR expires_at > created_at);
ALTER TABLE auth_rate_limits ADD CONSTRAINT attempts_nonnegative CHECK (attempt_count >= 0);
ALTER TABLE collections ADD CONSTRAINT collection_void_all_or_none CHECK ((voided_at IS NULL AND voided_by_user_id IS NULL AND void_reason IS NULL) OR (voided_at IS NOT NULL AND voided_by_user_id IS NOT NULL AND length(trim(void_reason)) > 0 AND void_reason IS NOT NULL));
ALTER TABLE expenses ADD CONSTRAINT expense_void_all_or_none CHECK ((voided_at IS NULL AND voided_by_user_id IS NULL AND void_reason IS NULL) OR (voided_at IS NOT NULL AND voided_by_user_id IS NOT NULL AND length(trim(void_reason)) > 0 AND void_reason IS NOT NULL));
ALTER TABLE settlement_transactions ADD CONSTRAINT movement_void_all_or_none CHECK ((voided_at IS NULL AND voided_by_user_id IS NULL AND void_reason IS NULL) OR (voided_at IS NOT NULL AND voided_by_user_id IS NOT NULL AND length(trim(void_reason)) > 0 AND void_reason IS NOT NULL));
-- Cross-row rules remain service responsibilities inside a transaction:
-- active participants for money, immutable locked snapshots, sufficient group cash,
-- actor authorization, token consumption, expiry, join/rotate serialization,
-- finance revision bump on money/roster edits, idempotency and payout caps.
