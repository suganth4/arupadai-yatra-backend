-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "OtpStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'CONSUMED', 'REVOKED');

-- CreateEnum
CREATE TYPE "AccountTokenPurpose" AS ENUM ('REGISTER', 'LINK_MEMBER');

-- CreateEnum
CREATE TYPE "RateLimitScope" AS ENUM ('OTP_REQUEST', 'OTP_VERIFY', 'REGISTER', 'REFRESH', 'JOIN_CODE', 'LINK_MEMBER');

-- CreateEnum
CREATE TYPE "TripStatus" AS ENUM ('ACTIVE', 'LOCKED', 'CLOSED');

-- CreateEnum
CREATE TYPE "TripRole" AS ENUM ('ADMIN', 'MEMBER');

-- CreateEnum
CREATE TYPE "ParticipantType" AS ENUM ('ADULT', 'CHILD');

-- CreateEnum
CREATE TYPE "MemberStatus" AS ENUM ('ACTIVE', 'REMOVED');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'UPI', 'BANK_TRANSFER', 'CARD');

-- CreateEnum
CREATE TYPE "FundingSource" AS ENUM ('GROUP_FUNDS', 'MEMBER_FUNDS');

-- CreateEnum
CREATE TYPE "VisitStatus" AS ENUM ('UPCOMING', 'ARRIVED', 'COMPLETED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "StopType" AS ENUM ('JOURNEY_STARTED', 'FOOD_STOP', 'FUEL_STOP', 'TOLL_GATE', 'PARKING', 'REST_STOP', 'ACCOMMODATION', 'OTHER');

-- CreateEnum
CREATE TYPE "SettlementDirection" AS ENUM ('DUE_RECEIVED', 'REFUND_PAID');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "mobile_number" VARCHAR(16) NOT NULL,
    "display_name" TEXT NOT NULL,
    "phone_verified_at" TIMESTAMPTZ(3) NOT NULL,
    "email" TEXT,
    "locale" VARCHAR(5) NOT NULL DEFAULT 'en',
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "otp_challenges" (
    "id" UUID NOT NULL,
    "mobile_number" VARCHAR(16) NOT NULL,
    "otp_hash" TEXT NOT NULL,
    "status" "OtpStatus" NOT NULL DEFAULT 'PENDING',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "provider_message_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),

    CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "family_id" UUID NOT NULL,
    "refresh_token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "replaced_by_id" UUID,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_tokens" (
    "id" UUID NOT NULL,
    "purpose" "AccountTokenPurpose" NOT NULL,
    "mobile_number" VARCHAR(16),
    "user_id" UUID,
    "member_id" UUID,
    "token_hash" TEXT NOT NULL,
    "issued_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "account_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_rate_limits" (
    "id" UUID NOT NULL,
    "scope" "RateLimitScope" NOT NULL,
    "key_hash" TEXT NOT NULL,
    "window_start" TIMESTAMPTZ(3) NOT NULL,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "blocked_until" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "auth_rate_limits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trips" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "start_place" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "default_target_paise" BIGINT NOT NULL,
    "child_default_target_paise" BIGINT NOT NULL,
    "vehicle" TEXT,
    "driver_details" TEXT,
    "status" "TripStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by_user_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "finance_revision" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "locked_at" TIMESTAMPTZ(3),

    CONSTRAINT "trips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_join_codes" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "code" VARCHAR(16) NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "trip_join_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_members" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "user_id" UUID,
    "name" TEXT NOT NULL,
    "contact_phone" VARCHAR(16),
    "role" "TripRole" NOT NULL DEFAULT 'MEMBER',
    "is_participant" BOOLEAN NOT NULL DEFAULT true,
    "status" "MemberStatus" NOT NULL DEFAULT 'ACTIVE',
    "target_paise" BIGINT NOT NULL,
    "participant_type" "ParticipantType" NOT NULL DEFAULT 'ADULT',
    "guardian_member_id" UUID,
    "expense_weight" INTEGER NOT NULL DEFAULT 2,
    "joined_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "trip_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collections" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "paid_by_member_id" UUID,
    "amount_paise" BIGINT NOT NULL,
    "paid_on" DATE NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reference" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_user_id" UUID,
    "void_reason" TEXT,

    CONSTRAINT "collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expense_categories" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_vehicle_expense" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expense_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "title" TEXT NOT NULL,
    "place" TEXT NOT NULL,
    "expense_at" TIMESTAMPTZ(3) NOT NULL,
    "funding_source" "FundingSource" NOT NULL,
    "payer_member_id" UUID,
    "method" "PaymentMethod" NOT NULL,
    "notes" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_user_id" UUID,
    "void_reason" TEXT,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expense_receipts" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "expense_id" UUID NOT NULL,
    "object_key" TEXT NOT NULL,
    "original_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "uploaded_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(3),
    "object_deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "expense_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "temple_visits" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "temple_id" UUID NOT NULL,
    "status" "VisitStatus" NOT NULL,
    "visit_at" TIMESTAMPTZ(3),
    "notes" TEXT,
    "updated_by_user_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "temple_visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journey_stops" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "place" TEXT NOT NULL,
    "stop_type" "StopType" NOT NULL,
    "stopped_at" TIMESTAMPTZ(3) NOT NULL,
    "notes" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "journey_stops_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_runs" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "finance_revision" BIGINT NOT NULL,
    "participant_count" INTEGER NOT NULL,
    "total_expense_weight" INTEGER NOT NULL,
    "total_collected_paise" BIGINT NOT NULL,
    "total_expense_paise" BIGINT NOT NULL,
    "group_expense_paise" BIGINT NOT NULL,
    "cash_before_paise" BIGINT NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlements" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "contribution_paise" BIGINT NOT NULL,
    "personal_expense_paise" BIGINT NOT NULL,
    "share_paise" BIGINT NOT NULL,
    "expense_weight" INTEGER NOT NULL,
    "net_paise" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_transactions" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "settlement_id" UUID NOT NULL,
    "counterparty_member_id" UUID,
    "direction" "SettlementDirection" NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reference" TEXT,
    "paid_at" TIMESTAMPTZ(3) NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(3),
    "voided_by_user_id" UUID,
    "void_reason" TEXT,

    CONSTRAINT "settlement_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "trip_id" UUID,
    "actor_user_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID,
    "before_data" JSONB,
    "after_data" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operation_requests" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "trip_id" UUID,
    "operation_type" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "response_status" INTEGER NOT NULL,
    "response_data" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "operation_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_mobile_number_key" ON "users"("mobile_number");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "otp_challenges_mobile_number_created_at_idx" ON "otp_challenges"("mobile_number", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_refresh_token_hash_key" ON "sessions"("refresh_token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "sessions_replaced_by_id_idx" ON "sessions"("replaced_by_id");

-- CreateIndex
CREATE INDEX "sessions_family_id_idx" ON "sessions"("family_id");

-- CreateIndex
CREATE UNIQUE INDEX "account_tokens_token_hash_key" ON "account_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "account_tokens_user_id_idx" ON "account_tokens"("user_id");

-- CreateIndex
CREATE INDEX "account_tokens_member_id_idx" ON "account_tokens"("member_id");

-- CreateIndex
CREATE INDEX "account_tokens_issued_by_user_id_idx" ON "account_tokens"("issued_by_user_id");

-- CreateIndex
CREATE INDEX "account_tokens_expires_at_idx" ON "account_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "auth_rate_limits_scope_key_hash_window_start_key" ON "auth_rate_limits"("scope", "key_hash", "window_start");

-- CreateIndex
CREATE INDEX "trips_created_by_user_id_idx" ON "trips"("created_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "trip_join_codes_code_key" ON "trip_join_codes"("code");

-- CreateIndex
CREATE INDEX "trip_join_codes_trip_id_idx" ON "trip_join_codes"("trip_id");

-- CreateIndex
CREATE INDEX "trip_join_codes_created_by_user_id_idx" ON "trip_join_codes"("created_by_user_id");

-- CreateIndex
CREATE INDEX "trip_members_trip_id_idx" ON "trip_members"("trip_id");

-- CreateIndex
CREATE INDEX "trip_members_user_id_idx" ON "trip_members"("user_id");

-- CreateIndex
CREATE INDEX "trip_members_trip_id_contact_phone_idx" ON "trip_members"("trip_id", "contact_phone");

-- CreateIndex
CREATE INDEX "trip_members_trip_id_guardian_member_id_idx" ON "trip_members"("trip_id", "guardian_member_id");

-- CreateIndex
CREATE UNIQUE INDEX "trip_members_trip_id_user_id_key" ON "trip_members"("trip_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "trip_members_trip_id_id_key" ON "trip_members"("trip_id", "id");

-- CreateIndex
CREATE INDEX "collections_trip_id_idx" ON "collections"("trip_id");

-- CreateIndex
CREATE INDEX "collections_trip_id_member_id_idx" ON "collections"("trip_id", "member_id");

-- CreateIndex
CREATE INDEX "collections_created_by_user_id_idx" ON "collections"("created_by_user_id");

-- CreateIndex
CREATE INDEX "collections_voided_by_user_id_idx" ON "collections"("voided_by_user_id");

-- CreateIndex
CREATE INDEX "collections_trip_id_paid_on_idx" ON "collections"("trip_id", "paid_on");

-- CreateIndex
CREATE INDEX "collections_trip_id_paid_by_member_id_idx" ON "collections"("trip_id", "paid_by_member_id");

-- CreateIndex
CREATE UNIQUE INDEX "expense_categories_code_key" ON "expense_categories"("code");

-- CreateIndex
CREATE UNIQUE INDEX "expense_categories_sort_order_key" ON "expense_categories"("sort_order");

-- CreateIndex
CREATE INDEX "expenses_trip_id_idx" ON "expenses"("trip_id");

-- CreateIndex
CREATE INDEX "expenses_category_id_idx" ON "expenses"("category_id");

-- CreateIndex
CREATE INDEX "expenses_trip_id_payer_member_id_idx" ON "expenses"("trip_id", "payer_member_id");

-- CreateIndex
CREATE INDEX "expenses_created_by_user_id_idx" ON "expenses"("created_by_user_id");

-- CreateIndex
CREATE INDEX "expenses_voided_by_user_id_idx" ON "expenses"("voided_by_user_id");

-- CreateIndex
CREATE INDEX "expenses_trip_id_expense_at_idx" ON "expenses"("trip_id", "expense_at");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_trip_id_id_key" ON "expenses"("trip_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "expense_receipts_object_key_key" ON "expense_receipts"("object_key");

-- CreateIndex
CREATE INDEX "expense_receipts_trip_id_idx" ON "expense_receipts"("trip_id");

-- CreateIndex
CREATE INDEX "expense_receipts_trip_id_expense_id_idx" ON "expense_receipts"("trip_id", "expense_id");

-- CreateIndex
CREATE INDEX "expense_receipts_uploaded_by_user_id_idx" ON "expense_receipts"("uploaded_by_user_id");

-- CreateIndex
CREATE INDEX "temple_visits_trip_id_idx" ON "temple_visits"("trip_id");

-- CreateIndex
CREATE INDEX "temple_visits_temple_id_idx" ON "temple_visits"("temple_id");

-- CreateIndex
CREATE INDEX "temple_visits_updated_by_user_id_idx" ON "temple_visits"("updated_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "temple_visits_trip_id_temple_id_key" ON "temple_visits"("trip_id", "temple_id");

-- CreateIndex
CREATE INDEX "journey_stops_trip_id_idx" ON "journey_stops"("trip_id");

-- CreateIndex
CREATE INDEX "journey_stops_created_by_user_id_idx" ON "journey_stops"("created_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "settlement_runs_trip_id_key" ON "settlement_runs"("trip_id");

-- CreateIndex
CREATE INDEX "settlement_runs_created_by_user_id_idx" ON "settlement_runs"("created_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "settlement_runs_trip_id_id_key" ON "settlement_runs"("trip_id", "id");

-- CreateIndex
CREATE INDEX "settlements_trip_id_idx" ON "settlements"("trip_id");

-- CreateIndex
CREATE INDEX "settlements_trip_id_run_id_idx" ON "settlements"("trip_id", "run_id");

-- CreateIndex
CREATE INDEX "settlements_trip_id_member_id_idx" ON "settlements"("trip_id", "member_id");

-- CreateIndex
CREATE UNIQUE INDEX "settlements_trip_id_id_key" ON "settlements"("trip_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "settlements_run_id_member_id_key" ON "settlements"("run_id", "member_id");

-- CreateIndex
CREATE INDEX "settlement_transactions_trip_id_idx" ON "settlement_transactions"("trip_id");

-- CreateIndex
CREATE INDEX "settlement_transactions_trip_id_settlement_id_idx" ON "settlement_transactions"("trip_id", "settlement_id");

-- CreateIndex
CREATE INDEX "settlement_transactions_created_by_user_id_idx" ON "settlement_transactions"("created_by_user_id");

-- CreateIndex
CREATE INDEX "settlement_transactions_voided_by_user_id_idx" ON "settlement_transactions"("voided_by_user_id");

-- CreateIndex
CREATE INDEX "settlement_transactions_trip_id_counterparty_member_id_idx" ON "settlement_transactions"("trip_id", "counterparty_member_id");

-- CreateIndex
CREATE INDEX "audit_logs_trip_id_idx" ON "audit_logs"("trip_id");

-- CreateIndex
CREATE INDEX "audit_logs_actor_user_id_idx" ON "audit_logs"("actor_user_id");

-- CreateIndex
CREATE INDEX "operation_requests_user_id_idx" ON "operation_requests"("user_id");

-- CreateIndex
CREATE INDEX "operation_requests_trip_id_idx" ON "operation_requests"("trip_id");

-- CreateIndex
CREATE INDEX "operation_requests_expires_at_idx" ON "operation_requests"("expires_at");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_replaced_by_id_fkey" FOREIGN KEY ("replaced_by_id") REFERENCES "sessions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "account_tokens" ADD CONSTRAINT "account_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "account_tokens" ADD CONSTRAINT "account_tokens_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "trip_members"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "account_tokens" ADD CONSTRAINT "account_tokens_issued_by_user_id_fkey" FOREIGN KEY ("issued_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "trip_join_codes" ADD CONSTRAINT "trip_join_codes_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "trip_join_codes" ADD CONSTRAINT "trip_join_codes_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "trip_members" ADD CONSTRAINT "trip_members_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "trip_members" ADD CONSTRAINT "trip_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "trip_members" ADD CONSTRAINT "trip_members_trip_id_guardian_member_id_fkey" FOREIGN KEY ("trip_id", "guardian_member_id") REFERENCES "trip_members"("trip_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_trip_id_member_id_fkey" FOREIGN KEY ("trip_id", "member_id") REFERENCES "trip_members"("trip_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_trip_id_paid_by_member_id_fkey" FOREIGN KEY ("trip_id", "paid_by_member_id") REFERENCES "trip_members"("trip_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_voided_by_user_id_fkey" FOREIGN KEY ("voided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "expense_categories"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_trip_id_payer_member_id_fkey" FOREIGN KEY ("trip_id", "payer_member_id") REFERENCES "trip_members"("trip_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_voided_by_user_id_fkey" FOREIGN KEY ("voided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "expense_receipts" ADD CONSTRAINT "expense_receipts_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "expense_receipts" ADD CONSTRAINT "expense_receipts_trip_id_expense_id_fkey" FOREIGN KEY ("trip_id", "expense_id") REFERENCES "expenses"("trip_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "expense_receipts" ADD CONSTRAINT "expense_receipts_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "temple_visits" ADD CONSTRAINT "temple_visits_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "temple_visits" ADD CONSTRAINT "temple_visits_temple_id_fkey" FOREIGN KEY ("temple_id") REFERENCES "temples"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "temple_visits" ADD CONSTRAINT "temple_visits_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "journey_stops" ADD CONSTRAINT "journey_stops_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "journey_stops" ADD CONSTRAINT "journey_stops_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "settlement_runs" ADD CONSTRAINT "settlement_runs_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "settlement_runs" ADD CONSTRAINT "settlement_runs_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_trip_id_run_id_fkey" FOREIGN KEY ("trip_id", "run_id") REFERENCES "settlement_runs"("trip_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_trip_id_member_id_fkey" FOREIGN KEY ("trip_id", "member_id") REFERENCES "trip_members"("trip_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "settlement_transactions" ADD CONSTRAINT "settlement_transactions_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "settlement_transactions" ADD CONSTRAINT "settlement_transactions_trip_id_settlement_id_fkey" FOREIGN KEY ("trip_id", "settlement_id") REFERENCES "settlements"("trip_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "settlement_transactions" ADD CONSTRAINT "settlement_transactions_trip_id_counterparty_member_id_fkey" FOREIGN KEY ("trip_id", "counterparty_member_id") REFERENCES "trip_members"("trip_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "settlement_transactions" ADD CONSTRAINT "settlement_transactions_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "settlement_transactions" ADD CONSTRAINT "settlement_transactions_voided_by_user_id_fkey" FOREIGN KEY ("voided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operation_requests" ADD CONSTRAINT "operation_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operation_requests" ADD CONSTRAINT "operation_requests_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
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

ALTER TABLE account_tokens ADD CONSTRAINT link_token_verified_phone
  CHECK (purpose <> 'LINK_MEMBER' OR mobile_number IS NOT NULL);
ALTER TABLE expense_receipts ADD CONSTRAINT receipt_deleted_after_removal
  CHECK (object_deleted_at IS NULL OR removed_at IS NOT NULL);
ALTER TABLE temple_visits ADD CONSTRAINT completed_visit_has_time
  CHECK (status <> 'COMPLETED' OR visit_at IS NOT NULL);
