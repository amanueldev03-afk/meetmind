ALTER TABLE "group_memberships"
ADD COLUMN "membership_version" integer DEFAULT 0 NOT NULL;

CREATE TABLE "telegram_meeting_login_codes" (
  "code_hash" text PRIMARY KEY,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "meeting_id" uuid NOT NULL REFERENCES "meetings"("id") ON DELETE CASCADE,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX "telegram_meeting_login_codes_expiry_idx"
ON "telegram_meeting_login_codes" ("expires_at");

CREATE INDEX "telegram_meeting_login_codes_meeting_idx"
ON "telegram_meeting_login_codes" ("meeting_id");
