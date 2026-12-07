import { createHash, randomBytes } from 'node:crypto';
import { lte, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { telegramMeetingLoginCodes } from '../db/schema/auth.schema.js';

const meetingLoginCodeTtlMs = 5 * 60_000;

export async function createTelegramMeetingLoginCode(
  userId: string,
  meetingId: string,
): Promise<string> {
  const code = randomBytes(32).toString('base64url');
  const codeHash = createHash('sha256').update(code).digest('hex');

  await db
    .delete(telegramMeetingLoginCodes)
    .where(lte(telegramMeetingLoginCodes.expiresAt, new Date()));
  await db.insert(telegramMeetingLoginCodes).values({
    codeHash,
    userId,
    meetingId,
    expiresAt: new Date(Date.now() + meetingLoginCodeTtlMs),
  });

  return code;
}

export async function consumeTelegramMeetingLoginCode(
  code: string,
): Promise<{ userId: string; meetingId: string } | undefined> {
  const codeHash = createHash('sha256').update(code).digest('hex');
  const result = await db.execute<{ userId: string; meetingId: string }>(sql`
    DELETE FROM "telegram_meeting_login_codes"
    WHERE "code_hash" = ${codeHash}
      AND "expires_at" > clock_timestamp()
    RETURNING "user_id" AS "userId", "meeting_id" AS "meetingId"
  `);

  return result.rows[0];
}
