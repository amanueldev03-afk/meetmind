ALTER TABLE "meetings"
ADD COLUMN IF NOT EXISTS "reminder_sent_10m" boolean DEFAULT false NOT NULL;

ALTER TABLE "meetings"
ADD COLUMN IF NOT EXISTS "start_notification_claimed_at" timestamp with time zone;
