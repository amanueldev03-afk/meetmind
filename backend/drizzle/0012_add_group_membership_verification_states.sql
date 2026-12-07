CREATE TABLE "group_membership_verification_states" (
  "group_id" uuid NOT NULL REFERENCES "telegram_groups"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "version" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "group_membership_verification_states_pk" PRIMARY KEY ("group_id", "user_id")
);
