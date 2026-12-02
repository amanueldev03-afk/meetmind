import { and, eq, gt, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { meetings } from '../db/schema/meetings.schema.js';
import { telegramGroups } from '../db/schema/users.schema.js';
import { recoverExpiredMeetingAdmissions } from '../services/meeting-admissions.service.js';
import {
  getMeetingStartDeepLink,
  sendMeetingReminderToGroup,
} from '../services/telegram.service.js';

const startReminderWindowMs = 3 * 60_000;
const startNotificationClaimLeaseMs = 10 * 60_000;
const intervalMs = 15_000;

let schedulerStarted = false;
let tickInProgress = false;
let schedulerInterval: ReturnType<typeof setInterval> | undefined;

async function sendStartReminders(now: Date): Promise<void> {
  const dueMeetings = await db
    .select({
      id: meetings.id,
      groupId: meetings.groupId,
      title: meetings.title,
      telegramChatId: telegramGroups.telegramGroupId,
    })
    .from(meetings)
    .innerJoin(telegramGroups, eq(meetings.groupId, telegramGroups.id))
    .where(
      and(
        eq(meetings.status, 'SCHEDULED'),
        eq(meetings.reminderSent1h, false),
        gte(meetings.scheduledAt, now),
        lte(meetings.scheduledAt, new Date(now.getTime() + startReminderWindowMs)),
      ),
    );

  for (const meeting of dueMeetings) {
    try {
      await sendMeetingReminderToGroup({
        telegramChatId: meeting.telegramChatId,
        groupId: meeting.groupId,
        meetingId: meeting.id,
        message: `⏳ Reminder: "${meeting.title}" starts soon!`,
        includeJoinButton: false,
      });
      await db
        .update(meetings)
        .set({ reminderSent1h: true, updatedAt: new Date() })
        .where(and(eq(meetings.id, meeting.id), eq(meetings.reminderSent1h, false)));
    } catch (error) {
      console.error(`Failed to send start reminder for meeting ${meeting.id}:`, error);
    }
  }
}

async function sendMeetingStartNotifications(now: Date): Promise<void> {
  const dueMeetings = await db
    .select({
      id: meetings.id,
      groupId: meetings.groupId,
      title: meetings.title,
      telegramChatId: telegramGroups.telegramGroupId,
    })
    .from(meetings)
    .innerJoin(telegramGroups, eq(meetings.groupId, telegramGroups.id))
    .where(
      and(
        inArray(meetings.status, ['SCHEDULED', 'LIVE']),
        eq(meetings.startNotificationSent, false),
        lte(meetings.scheduledAt, now),
        gt(meetings.expiresAt, now),
      ),
    );

  for (const meeting of dueMeetings) {
      const claimAt = new Date();
    const [claimedMeeting] = await db
      .update(meetings)
      .set({
        status: 'LIVE',
          startedAt: sql`COALESCE(${meetings.startedAt}, ${claimAt})`,
          startNotificationClaimedAt: claimAt,
          updatedAt: claimAt,
      })
      .where(
        and(
          eq(meetings.id, meeting.id),
          inArray(meetings.status, ['SCHEDULED', 'LIVE']),
          eq(meetings.startNotificationSent, false),
          or(
            isNull(meetings.startNotificationClaimedAt),
            lte(
              meetings.startNotificationClaimedAt,
              new Date(claimAt.getTime() - startNotificationClaimLeaseMs),
            ),
          ),
          lte(meetings.scheduledAt, claimAt),
          gt(meetings.expiresAt, claimAt),
        ),
      )
      .returning({ id: meetings.id });
    if (!claimedMeeting) {
      continue;
    }

    try {
      await sendMeetingReminderToGroup({
        telegramChatId: meeting.telegramChatId,
        groupId: meeting.groupId,
        meetingId: meeting.id,
        message: `🚀 "${meeting.title}" has started!`,
        includeJoinButton: true,
        joinUrl: await getMeetingStartDeepLink(meeting.id),
      });
      await db
        .update(meetings)
        .set({
          startNotificationSent: true,
          startNotificationClaimedAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(meetings.id, meeting.id),
            eq(meetings.startNotificationClaimedAt, claimAt),
            eq(meetings.startNotificationSent, false),
          ),
        );
    } catch (error) {
      console.error(`Failed to send start notification for meeting ${meeting.id}:`, error);
      try {
        await db
          .update(meetings)
          .set({ startNotificationClaimedAt: null })
          .where(
            and(
              eq(meetings.id, meeting.id),
              eq(meetings.startNotificationClaimedAt, claimAt),
              eq(meetings.startNotificationSent, false),
            ),
          );
      } catch (resetError) {
        console.error(
          `Failed to reset start notification state for meeting ${meeting.id}:`,
          resetError,
        );
      }
    }
  }
}

async function runReminderTick(): Promise<void> {
  if (tickInProgress) {
    return;
  }
  tickInProgress = true;
  try {
    const now = new Date();
    const results = await Promise.allSettled([
      recoverExpiredMeetingAdmissions(),
      sendStartReminders(now),
      sendMeetingStartNotifications(now),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        console.error('Meeting reminder or admission recovery task failed:', result.reason);
      }
    }
  } finally {
    tickInProgress = false;
  }
}

export function startReminderScheduler(): void {
  if (schedulerStarted) {
    return;
  }
  schedulerStarted = true;
  void runReminderTick();
  schedulerInterval = setInterval(() => {
    void runReminderTick();
  }, intervalMs);
}

export function stopReminderScheduler(): void {
  if (schedulerInterval !== undefined) {
    clearInterval(schedulerInterval);
    schedulerInterval = undefined;
  }
  schedulerStarted = false;
}