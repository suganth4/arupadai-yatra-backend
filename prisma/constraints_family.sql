-- V6 additions only. Apply once after the Prisma-generated V6 DDL.
-- For an existing populated V5 DB: use staged migration/backfills (see guide).
ALTER TABLE trips ADD CONSTRAINT trip_child_nonnegative CHECK (child_default_target_paise >= 0);
ALTER TABLE trip_members ADD CONSTRAINT member_weight_valid CHECK (
  (is_participant AND ((participant_type = 'ADULT' AND expense_weight = 2)
                    OR (participant_type = 'CHILD' AND expense_weight = 1)))
  OR (NOT is_participant AND participant_type = 'ADULT' AND expense_weight = 0)
);
ALTER TABLE trip_members ADD CONSTRAINT member_family_shape CHECK (
  (participant_type = 'ADULT' AND guardian_member_id IS NULL) OR
  (participant_type = 'CHILD' AND guardian_member_id IS NOT NULL AND guardian_member_id <> id
   AND user_id IS NULL AND contact_phone IS NULL AND role = 'MEMBER' AND is_participant)
);
ALTER TABLE settlement_runs ADD CONSTRAINT run_weight_positive CHECK (total_expense_weight > 0);
ALTER TABLE settlements ADD CONSTRAINT settlement_weight_valid CHECK (expense_weight IN (0, 1, 2));
-- Cross-row rules in the service, under one trip-row lock:
-- guardian must be an active adult participant on same trip; cannot remove guardian with active children.
-- Only direct adult identities can redeem join/claim tokens. Do not give a child a userId.
-- payer/counterparty must be beneficiary or assigned guardian (or NULL legacy).
-- Child/adult targets are snapshots at add time; rate changes affect only future participants.
-- Every financial/roster write increments financeRevision while ACTIVE; LOCKED permits only settlement movements.
-- Each settlement movement direction matches sign of net; sum <= absolute net; cash >= 0.
-- Finalization freezes roster, weights, contributions and expenses; close when all obligations and cash are zero.
