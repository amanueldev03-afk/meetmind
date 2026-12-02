ALTER TABLE "meetings"
ADD COLUMN IF NOT EXISTS "start_notification_sent" boolean DEFAULT false NOT NULL;

UPDATE "meetings"
SET "start_notification_sent" = true
WHERE "status" <> 'SCHEDULED';
