CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS "shared_files" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "meeting_id" uuid NOT NULL REFERENCES "meetings"("id") ON DELETE CASCADE,
  "uploaded_by_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "file_name" text NOT NULL,
  "file_url" text NOT NULL,
  "cloudinary_public_id" text,
  "content_type" text,
  "size_bytes" bigint,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "shared_files_meeting_created_idx"
  ON "shared_files" ("meeting_id", "created_at");
CREATE INDEX IF NOT EXISTS "shared_files_uploaded_by_idx"
  ON "shared_files" ("uploaded_by_id");

DO $$ BEGIN
  CREATE TYPE "meeting_artifact_status" AS ENUM ('PENDING', 'TRANSCRIBING', 'SUMMARIZING', 'COMPLETED', 'FAILED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "action_item_status" AS ENUM ('OPEN', 'IN_PROGRESS', 'DONE', 'UNRESOLVED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "meeting_artifacts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "meeting_id" uuid NOT NULL REFERENCES "meetings"("id") ON DELETE CASCADE,
  "status" "meeting_artifact_status" NOT NULL DEFAULT 'PENDING',
  "audio_cloudinary_url" text,
  "audio_cloudinary_public_id" text,
  "transcript_json" jsonb,
  "summary_md" text,
  "decisions_json" jsonb,
  "embedding" vector(1536),
  "completed_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "meeting_artifacts_meeting_id_uidx"
  ON "meeting_artifacts" ("meeting_id");
CREATE INDEX IF NOT EXISTS "meeting_artifacts_status_created_idx"
  ON "meeting_artifacts" ("status", "created_at");

CREATE TABLE IF NOT EXISTS "action_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "meeting_id" uuid NOT NULL REFERENCES "meetings"("id") ON DELETE CASCADE,
  "artifact_id" uuid REFERENCES "meeting_artifacts"("id") ON DELETE SET NULL,
  "assignee_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "carried_over_from_id" uuid REFERENCES "action_items"("id") ON DELETE SET NULL,
  "title" text NOT NULL,
  "description" text,
  "status" "action_item_status" NOT NULL DEFAULT 'OPEN',
  "due_at" timestamptz,
  "completed_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "action_items_meeting_status_idx"
  ON "action_items" ("meeting_id", "status");
CREATE INDEX IF NOT EXISTS "action_items_assignee_status_idx"
  ON "action_items" ("assignee_id", "status");
CREATE INDEX IF NOT EXISTS "action_items_carried_over_from_idx"
  ON "action_items" ("carried_over_from_id");
