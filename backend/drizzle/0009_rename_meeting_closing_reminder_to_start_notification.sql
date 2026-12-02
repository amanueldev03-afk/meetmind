ALTER TABLE "meetings"
RENAME COLUMN "reminder_sent_10m" TO "start_notification_sent";

UPDATE "meetings"
SET "start_notification_sent" = true
WHERE "status" <> 'SCHEDULED';
