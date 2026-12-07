import { and, eq, gt, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { meetings } from '../db/schema/meetings.schema.js';
import { telegramGroups } from '../db/schema/users.schema.js';
import { recoverExpiredMeetingAdmissions } from '../services/meeting-admissions.service.js';
import { sendMeetingReminderToGroup } from '../services/telegram.service.js';

const startReminderWindowMs = 3 * 60_000;
const startNotificationClaimLeaseMs = 10 * 60_000;
const intervalMs = 15_000;
const maximumNotificationAckRetryDelayMs = 60_000;

let schedulerStarted = false;
let reminderWorkInProgress = false;
let recoveryInProgress = false;
let schedulerInterval: ReturnType<typeof setInterval> | undefined;
const pendingStartNotificationAcks = new Set<string>();
const pendingStartReminderClaims = new Map<string, { claimAt: Date; delivered: boolean }>();

async function retryPendingStartReminderClaimUpdates(): Promise<void> {
  for (const [meetingId, claim] of pendingStartReminderClaims) {
    try {
      const [updated] = await db
        .update(meetings)
        .set({
          ...(claim.delivered ? {} : { reminderSent1h: false }),
          reminderClaimedAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(meetings.id, meetingId),
            eq(meetings.reminderSent1h, true),
            eq(meetings.reminderClaimedAt, claim.claimAt),
          ),
        )
        .returning({ id: meetings.id });
      if (!updated) {
        console.error(
          `Could not update start reminder state for meeting ${meetingId}; its claim changed.`,
        );
      }
      pendingStartReminderClaims.delete(meetingId);
    } catch (error) {
      console.error(`Failed to update start reminder state for meeting ${meetingId}:`, error);
    }
  }
}

function rememberStartReminderClaim(
  meetingId: string,
  claimAt: Date,
  delivered: boolean,
): void {
  pendingStartReminderClaims.set(meetingId, { claimAt, delivered });
}

async function sendStartReminders(now: Date): Promise<void> {
  await retryPendingStartReminderClaimUpdates();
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
        eq(telegramGroups.isSuspended, false),
        gte(meetings.scheduledAt, now),
        lte(meetings.scheduledAt, new Date(now.getTime() + startReminderWindowMs)),
        or(isNull(meetings.expiresAt), gt(meetings.expiresAt, now)),
      ),
    );

  for (const meeting of dueMeetings) {
    const claimAt = new Date();
    const [claimedMeeting] = await db
      .update(meetings)
      .set({
        reminderSent1h: true,
        reminderClaimedAt: claimAt,
        updatedAt: claimAt,
      })
      .where(
        and(
          eq(meetings.id, meeting.id),
          eq(meetings.status, 'SCHEDULED'),
          eq(meetings.reminderSent1h, false),
          gte(meetings.scheduledAt, claimAt),
          lte(meetings.scheduledAt, new Date(claimAt.getTime() + startReminderWindowMs)),
          or(isNull(meetings.expiresAt), gt(meetings.expiresAt, claimAt)),
          sql`EXISTS (
            SELECT 1
            FROM ${telegramGroups}
            WHERE ${telegramGroups.id} = ${meetings.groupId}
              AND ${telegramGroups.isSuspended} = false
          )`,
        ),
      )
      .returning({ id: meetings.id });
    if (!claimedMeeting) {
      continue;
    }

    const sendAt = new Date();
    let currentMeeting:
      | {
          id: string;
          groupId: string;
          title: string;
          telegramChatId: string;
        }
      | undefined;
    try {
      [currentMeeting] = await db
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
            eq(meetings.id, meeting.id),
            eq(meetings.status, 'SCHEDULED'),
            eq(meetings.reminderSent1h, true),
            eq(meetings.reminderClaimedAt, claimAt),
            eq(telegramGroups.isSuspended, false),
            gte(meetings.scheduledAt, sendAt),
            lte(meetings.scheduledAt, new Date(sendAt.getTime() + startReminderWindowMs)),
            or(isNull(meetings.expiresAt), gt(meetings.expiresAt, sendAt)),
          ),
        )
        .limit(1);
    } catch (error) {
      console.error(`Failed to recheck start reminder meeting ${meeting.id}:`, error);
      rememberStartReminderClaim(meeting.id, claimAt, false);
      continue;
    }
    if (!currentMeeting) {
      rememberStartReminderClaim(meeting.id, claimAt, false);
      continue;
    }

    try {
      await sendMeetingReminderToGroup({
        telegramChatId: currentMeeting.telegramChatId,
        groupId: currentMeeting.groupId,
        meetingId: currentMeeting.id,
        message: `⏳ Reminder: "${currentMeeting.title}" starts soon!`,
        includeJoinButton: true,
      });
      rememberStartReminderClaim(currentMeeting.id, claimAt, true);
    } catch (error) {
      console.error(`Failed to send start reminder for meeting ${currentMeeting.id}:`, error);
      rememberStartReminderClaim(currentMeeting.id, claimAt, false);
    }
  }
}

async function acknowledgeDeliveredStartNotification(
  meetingId: string,
  claimAt: Date,
): Promise<void> {
  let attempt = 0;
  let retryDelayMs = 1_000;
  try {
    while (true) {
      try {
        const [acknowledged] = await db
          .update(meetings)
          .set({
            startNotificationSent: true,
            startNotificationClaimedAt: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(meetings.id, meetingId),
              eq(meetings.startNotificationClaimedAt, claimAt),
              eq(meetings.startNotificationSent, false),
            ),
          )
          .returning({ id: meetings.id });

        if (!acknowledged) {
          console.error(
            `Could not acknowledge delivered start notification for meeting ${meetingId}; its claim changed.`,
          );
        }
        return;
      } catch (error) {
        console.error(
          `Failed to acknowledge delivered start notification for meeting ${meetingId} (attempt ${attempt + 1}):`,
          error,
        );
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, retryDelayMs);
          timer.unref();
        });
        retryDelayMs = Math.min(retryDelayMs * 2, maximumNotificationAckRetryDelayMs);
        attempt += 1;
      }
    }
  } finally {
    pendingStartNotificationAcks.delete(meetingId);
  }
}

async function resetStartNotificationClaim(meetingId: string, claimAt: Date): Promise<void> {
  try {
    await db
      .update(meetings)
      .set({ startNotificationClaimedAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(meetings.id, meetingId),
          eq(meetings.startNotificationClaimedAt, claimAt),
          eq(meetings.startNotificationSent, false),
        ),
      );
  } catch (error) {
    console.error(`Failed to reset start notification state for meeting ${meetingId}:`, error);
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
        eq(telegramGroups.isSuspended, false),
        lte(meetings.scheduledAt, now),
        or(isNull(meetings.expiresAt), gt(meetings.expiresAt, now)),
      ),
    );

  for (const meeting of dueMeetings) {
    if (pendingStartNotificationAcks.has(meeting.id)) {
      continue;
    }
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
          or(isNull(meetings.expiresAt), gt(meetings.expiresAt, claimAt)),
          sql`EXISTS (
            SELECT 1
            FROM ${telegramGroups}
            WHERE ${telegramGroups.id} = ${meetings.groupId}
              AND ${telegramGroups.isSuspended} = false
          )`,
        ),
      )
      .returning({ id: meetings.id });
    if (!claimedMeeting) {
      continue;
    }

    const sendAt = new Date();
    let currentMeeting:
      | {
          id: string;
          groupId: string;
          title: string;
          telegramChatId: string;
        }
      | undefined;
    try {
      [currentMeeting] = await db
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
            eq(meetings.id, meeting.id),
            inArray(meetings.status, ['SCHEDULED', 'LIVE']),
            eq(meetings.startNotificationSent, false),
            eq(meetings.startNotificationClaimedAt, claimAt),
            eq(telegramGroups.isSuspended, false),
            lte(meetings.scheduledAt, sendAt),
            or(isNull(meetings.expiresAt), gt(meetings.expiresAt, sendAt)),
          ),
        )
        .limit(1);
    } catch (error) {
      console.error(`Failed to recheck start notification meeting ${meeting.id}:`, error);
      await resetStartNotificationClaim(meeting.id, claimAt);
      continue;
    }
    if (!currentMeeting) {
      await resetStartNotificationClaim(meeting.id, claimAt);
      continue;
    }

    try {
      await sendMeetingReminderToGroup({
        telegramChatId: currentMeeting.telegramChatId,
        groupId: currentMeeting.groupId,
        meetingId: currentMeeting.id,
        message: `🚀 "${currentMeeting.title}" has started!`,
        includeJoinButton: true,
      });
    } catch (error) {
      console.error(`Failed to send start notification for meeting ${currentMeeting.id}:`, error);
      await resetStartNotificationClaim(currentMeeting.id, claimAt);
      continue;
    }

    pendingStartNotificationAcks.add(currentMeeting.id);
    void acknowledgeDeliveredStartNotification(currentMeeting.id, claimAt);
  }
}

async function runAdmissionRecovery(): Promise<void> {
  if (recoveryInProgress) {
    return;
  }
  recoveryInProgress = true;
  try {
    await recoverExpiredMeetingAdmissions();
  } catch (error) {
    console.error('Expired meeting admission recovery failed:', error);
  } finally {
    recoveryInProgress = false;
  }
}

async function runReminderTick(): Promise<void> {
  void runAdmissionRecovery();
  if (reminderWorkInProgress) {
    return;
  }
  reminderWorkInProgress = true;
  try {
    const now = new Date();
    const results = await Promise.allSettled([
      sendStartReminders(now),
      sendMeetingStartNotifications(now),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        console.error('Meeting reminder task failed:', result.reason);
      }
    }
  } finally {
    reminderWorkInProgress = false;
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
