import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { meetings } from './meetings.schema.js';
import { users } from './users.schema.js';

export const telegramMeetingLoginCodes = pgTable(
  'telegram_meeting_login_codes',
  {
    codeHash: text('code_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('telegram_meeting_login_codes_expiry_idx').on(table.expiresAt),
    index('telegram_meeting_login_codes_meeting_idx').on(table.meetingId),
  ],
);
