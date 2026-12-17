import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { auditLogs } from '../../db/schema/audit.schema.js';
import {
  attendanceLogs,
  meetingAccessTokenIssuances,
  meetings,
} from '../../db/schema/meetings.schema.js';
import { groupMemberships, telegramGroups, users } from '../../db/schema/users.schema.js';
import {
  announceMeetingEndedToGroup,
  announceMeetingToGroup,
  verifyGroupMembership,
} from '../../services/telegram.service.js';
import {
  createMeetingAccessToken,
  deleteLiveKitRoom,
  meetingAccessTokenTtlMs,
  revokeMeetingAccessTokens,
  startRoomCompositeEgress,
  stopLiveKitEgress,
} from '../../services/livekit.service.js';
import {
  commitMeetingAdmission,
  releaseMeetingAdmission,
  rollbackMeetingAdmissionCommit,
  renewMeetingAdmission,
  reserveMeetingAdmission,
} from '../../services/meeting-admissions.service.js';
import { verifyAndUpdateGroupMembership } from '../../services/group-membership-verification.service.js';
import { verifyTelegramGroupJoinToken } from '../../services/meeting-join-token.service.js';
import { groupIdSchema } from '../groups/groups.schema.js';
import { getJwtSecret } from '../auth/auth.utils.js';
import {
  createMeetingSchema,
  joinMeetingSchema,
  meetingIdParamsSchema,
} from './meetings.schema.js';

const meetingResponseColumns = {
  id: meetings.id,
  groupId: meetings.groupId,
  createdById: meetings.createdById,
  creatorDisplayName: users.displayName,
  title: meetings.title,
  agenda: meetings.description,
  status: meetings.status,
  scheduledAt: meetings.scheduledAt,
  startedAt: meetings.startedAt,
  endedAt: meetings.endedAt,
  seriesId: meetings.seriesId,
  isRecurring: isNotNull(meetings.seriesId),
  expiresAt: meetings.expiresAt,
  livekitRoomName: meetings.livekitRoomName,
  recordAudio: meetings.recordAudio,
  createdAt: meetings.createdAt,
  updatedAt: meetings.updatedAt,
};

function omitAdmissionCount<
  T extends {
    admissionCount: number;
    hasIssuedAdmission: boolean;
    shutdownAt: Date | null;
    egressId?: string | null;
  },
>(meeting: T) {
  const {
    admissionCount: _admissionCount,
    hasIssuedAdmission: _hasIssuedAdmission,
    shutdownAt: _shutdownAt,
    egressId: _egressId,
    ...responseMeeting
  } = meeting;
  return responseMeeting;
}

const activeEgressStarts = new Set<string>();

function isTransientTelegramNetworkError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth += 1) {
    if (typeof current === 'string') {
      return /ETIMEDOUT|fetch failed/i.test(current);
    }
    if (typeof current !== 'object') {
      return false;
    }

    const details = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (/ETIMEDOUT|fetch failed/i.test(`${details.code ?? ''} ${details.message ?? ''}`)) {
      return true;
    }
    current = details.cause;
  }
  return false;
}

export async function createMeeting(req: Request, res: Response): Promise<void> {
  const body =
    typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body)
      ? req.body
      : {};
  const groupId = req.params.groupId ?? req.body?.groupId ?? req.query?.groupId;
  const parsed = createMeetingSchema.safeParse({ ...body, groupId });
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid meeting details.', details: parsed.error.issues });
    return;
  }

  const [group] = await db
    .select({ telegramChatId: telegramGroups.telegramGroupId })
    .from(telegramGroups)
    .where(eq(telegramGroups.id, parsed.data.groupId))
    .limit(1);
  if (!group) {
    res.status(404).json({ error: 'Group not found.' });
    return;
  }

  const scheduledAt = new Date(parsed.data.scheduledAt);
  const occurrenceCount = parsed.data.isRecurring ? (parsed.data.recurringWeeks ?? 2) : 1;
  const seriesId = parsed.data.isRecurring ? randomUUID() : null;
  const rows = Array.from({ length: occurrenceCount }, (_, index) => {
    const occurrenceScheduledAt = new Date(scheduledAt.getTime() + index * 7 * 24 * 60 * 60_000);
    return {
      id: randomUUID(),
      groupId: parsed.data.groupId,
      createdById: req.user!.id,
      title: parsed.data.title,
      description: parsed.data.agenda ?? null,
      recordAudio: parsed.data.recordAudio,
      scheduledAt: occurrenceScheduledAt,
      expiresAt: new Date(occurrenceScheduledAt.getTime() + parsed.data.durationMinutes * 60 * 1000),
      livekitRoomName: `meetmind-${randomUUID()}`,
      seriesId,
    };
  });

  const [createdMeetings] = await db.batch([
    db.insert(meetings).values(rows).returning(),
    db.insert(auditLogs).values({
      groupId: parsed.data.groupId,
      actorId: req.user!.id,
      action: 'MEETING_SCHEDULED',
      metadata: {
        meetingIds: rows.map((meeting) => meeting.id),
        seriesId,
        occurrenceCount: rows.length,
      },
    }),
  ]);
  const firstMeeting = createdMeetings[0];

  await announceMeetingToGroup({
    telegramChatId: group.telegramChatId,
    meetingId: firstMeeting.id,
    title: firstMeeting.title,
    agenda: firstMeeting.description,
    scheduledAt: firstMeeting.scheduledAt,
    expiresAt: rows[0].expiresAt,
  });

  res.status(201).json({
    meetings: createdMeetings.map((meeting) => ({
      ...omitAdmissionCount(meeting),
      agenda: meeting.description,
      isRecurring: meeting.seriesId !== null,
    })),
  });
}

export async function listMeetings(req: Request, res: Response): Promise<void> {
  const parsedGroupId = groupIdSchema.safeParse(req.query.groupId);
  if (!parsedGroupId.success) {
    res.status(400).json({ error: 'A valid groupId query parameter is required.' });
    return;
  }

  const meetingRows = await db
    .select(meetingResponseColumns)
    .from(meetings)
    .leftJoin(users, eq(meetings.createdById, users.id))
    .where(eq(meetings.groupId, parsedGroupId.data))
    .orderBy(desc(meetings.scheduledAt));

  res.json({ meetings: meetingRows });
}

export async function getMeetingById(req: Request, res: Response): Promise<void> {
  const meetingId = req.meeting!.id;
  const [meeting] = await db
    .select(meetingResponseColumns)
    .from(meetings)
    .leftJoin(users, eq(meetings.createdById, users.id))
    .where(eq(meetings.id, meetingId))
    .limit(1);

  if (!meeting) {
    res.status(404).json({ error: 'Meeting not found.' });
    return;
  }
  res.json({ meeting });
}

export async function cancelMeeting(req: Request, res: Response): Promise<void> {
  const updatedAt = new Date();
  const [cancelled] = (
    await db.execute<{ id: string }>(sql`
      WITH cancelled_meeting AS (
        UPDATE ${meetings}
        SET status = 'CANCELLED', updated_at = ${updatedAt}
        WHERE id = ${req.meeting!.id} AND status = 'SCHEDULED'
        RETURNING id, group_id
      ),
      audit AS (
        INSERT INTO ${auditLogs} ("group_id", "actor_id", "action", "metadata")
        SELECT
          group_id,
          ${req.user!.id},
          'MEETING_CANCELLED',
          jsonb_build_object('meetingId', id)
        FROM cancelled_meeting
        RETURNING "id"
      )
      SELECT id FROM cancelled_meeting
    `)
  ).rows;

  if (!cancelled) {
    res.status(409).json({ error: 'Only scheduled meetings can be cancelled.' });
    return;
  }

  res.json({
    meeting: omitAdmissionCount({
      ...req.meeting!,
      status: 'CANCELLED',
      updatedAt,
    }),
  });
}

export async function joinMeeting(req: Request, res: Response): Promise<void> {
  const parsedParams = meetingIdParamsSchema.safeParse(req.params);
  if (!parsedParams.success) {
    res.status(400).json({ error: 'Invalid meeting ID.' });
    return;
  }

  const [meeting] = await db
    .select()
    .from(meetings)
    .where(eq(meetings.id, parsedParams.data.id))
    .limit(1);
  if (!meeting) {
    res.status(404).json({ error: 'Meeting not found.' });
    return;
  }

  const parsedBody = joinMeetingSchema.safeParse(req.body ?? {});
  if (!parsedBody.success) {
    res.status(400).json({ error: 'Invalid meeting join details.' });
    return;
  }
  if (parsedBody.data.groupJoinToken) {
    const jwtSecret = getJwtSecret();
    if (!jwtSecret) {
      res.status(500).json({ error: 'JWT authentication is not configured.' });
      return;
    }

    const claims = verifyTelegramGroupJoinToken(parsedBody.data.groupJoinToken, jwtSecret);
    if (
      !claims ||
      claims.groupId !== meeting.groupId ||
      claims.meetingId !== meeting.id
    ) {
      res.status(401).json({ error: 'Invalid or expired meeting link.' });
      return;
    }
  }

  if (meeting.status === 'ENDED' || meeting.status === 'CANCELLED') {
    res.status(410).json({ error: 'This meeting is no longer available.' });
    return;
  }
  const now = new Date();
  if (meeting.expiresAt && now >= meeting.expiresAt) {
    res.status(410).json({ error: 'This meeting has passed its close time.' });
    return;
  }
  if (now < meeting.scheduledAt) {
    res.status(403).json({
      error: 'Meeting has not started yet.',
    });
    return;
  }
  if (meeting.status === 'ENDING') {
    res.status(409).json({ error: 'This meeting is ending.' });
    return;
  }

  const [group] = await db
    .select({
      telegramChatId: telegramGroups.telegramGroupId,
      isSuspended: telegramGroups.isSuspended,
    })
    .from(telegramGroups)
    .where(eq(telegramGroups.id, meeting.groupId))
    .limit(1);
  if (!group) {
    res.status(404).json({ error: 'Meeting group not found.' });
    return;
  }

  const [user] = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      telegramUserId: users.telegramUserId,
    })
    .from(users)
    .where(eq(users.id, req.user!.id))
    .limit(1);
  if (!user) {
    res.status(401).json({ error: 'Authenticated user was not found.' });
    return;
  }

  const [membership] = await db
    .select({ id: groupMemberships.id })
    .from(groupMemberships)
    .where(
      and(
        eq(groupMemberships.groupId, meeting.groupId),
        eq(groupMemberships.userId, user.id),
      ),
    )
    .limit(1);
  if (!membership || group.isSuspended) {
    res.status(403).json({ error: 'You do not have access to this meeting group.' });
    return;
  }

  let membershipVerification: Awaited<ReturnType<typeof verifyAndUpdateGroupMembership>>;
  const telegramUserId = user.telegramUserId;
  if (!telegramUserId) {
    membershipVerification = { status: 'not_member', removed: false };
  } else {
    let telegramVerificationFailed = false;
    let telegramVerificationError: unknown;
    try {
      membershipVerification = await verifyAndUpdateGroupMembership(
        meeting.groupId,
        user.id,
        async () => {
          try {
            return await verifyGroupMembership(group.telegramChatId, telegramUserId);
          } catch (error) {
            telegramVerificationFailed = true;
            telegramVerificationError = error;
            throw error;
          }
        },
        {
          actorId: user.id,
          meetingId: meeting.id,
          telegramUserId,
        },
      );
    } catch (error) {
      if (
        telegramVerificationFailed &&
        isTransientTelegramNetworkError(telegramVerificationError)
      ) {
        let recentMembership: { lastVerifiedAt: Date } | undefined;
        try {
          [recentMembership] = await db
            .select({ lastVerifiedAt: groupMemberships.lastVerifiedAt })
            .from(groupMemberships)
            .where(
              and(
                eq(groupMemberships.groupId, meeting.groupId),
                eq(groupMemberships.userId, user.id),
              ),
            )
            .limit(1);
        } catch (membershipError) {
          console.error(
            `Could not load cached Telegram membership for user ${user.id}:`,
            membershipError,
          );
          res.status(503).json({ error: 'Could not verify Telegram group membership.' });
          return;
        }

        const verificationAgeMs = recentMembership
          ? Date.now() - recentMembership.lastVerifiedAt.getTime()
          : Number.POSITIVE_INFINITY;
        if (verificationAgeMs >= 0 && verificationAgeMs <= 24 * 60 * 60_000) {
          console.warn(
            `Telegram membership verification timed out for user ${user.id}; using membership verified within the last 24 hours.`,
          );
          membershipVerification = { status: 'member' };
        } else {
          console.error(
            `Telegram membership verification failed for user ${user.id}:`,
            telegramVerificationError,
          );
          res.status(503).json({ error: 'Could not verify Telegram group membership.' });
          return;
        }
      } else {
        console.error(`Telegram membership verification failed for user ${user.id}:`, error);
        res.status(502).json({ error: 'Could not verify Telegram group membership.' });
        return;
      }
    }
  }

  if (membershipVerification?.status === 'not_member') {
    res.status(403).json({ error: 'You must be a current Telegram group member to join.' });
    return;
  }
  if (membershipVerification?.status !== 'member') {
    const changed = membershipVerification?.status === 'changed';
    res.status(changed ? 409 : 502).json({
      error: changed
        ? 'Group membership changed during verification. Please try again.'
        : 'Could not verify Telegram group membership.',
    });
    return;
  }

  const livekitUrl = process.env.LIVEKIT_URL?.trim();
  const livekitApiKey = process.env.LIVEKIT_API_KEY?.trim();
  const livekitApiSecret = process.env.LIVEKIT_API_SECRET?.trim();
  const missingLiveKitVariables = [
    !livekitUrl && 'LIVEKIT_URL',
    !livekitApiKey && 'LIVEKIT_API_KEY',
    !livekitApiSecret && 'LIVEKIT_API_SECRET',
  ].filter((variable): variable is string => Boolean(variable));
  if (missingLiveKitVariables.length > 0) {
    console.error(
      `LiveKit configuration is missing ${missingLiveKitVariables.join(', ')} for meeting ${meeting.id}.`,
    );
    res.status(503).json({ error: 'LiveKit credentials missing in backend/.env' });
    return;
  }
  if (!meeting.livekitRoomName) {
    console.error(`Meeting ${meeting.id} has no LiveKit room name.`);
    res.status(503).json({ error: 'LiveKit is not configured for this meeting.' });
    return;
  }

  const admission = await reserveMeetingAdmission(meeting.id, user.id);

  if (!admission) {
    const [currentMeeting] = await db
      .select()
      .from(meetings)
      .where(eq(meetings.id, meeting.id))
      .limit(1);
    if (!currentMeeting) {
      res.status(404).json({ error: 'Meeting not found.' });
      return;
    }
    if (currentMeeting.status === 'ENDED' || currentMeeting.status === 'CANCELLED') {
      res.status(410).json({ error: 'This meeting is no longer available.' });
      return;
    }
    if (currentMeeting.status === 'ENDING') {
      res.status(409).json({ error: 'This meeting is ending.' });
      return;
    }
    if (currentMeeting.expiresAt && new Date() >= currentMeeting.expiresAt) {
      res.status(410).json({ error: 'This meeting has passed its close time.' });
      return;
    }
    if (new Date() < currentMeeting.scheduledAt) {
      res.status(403).json({
        error: 'Meeting has not started yet.',
      });
      return;
    }
    if (!currentMeeting.livekitRoomName) {
      res.status(503).json({ error: 'LiveKit is not configured for this meeting.' });
      return;
    }
    res.status(409).json({ error: 'Could not reserve a place in this meeting.' });
    return;
  }

  const activeMeeting = {
    ...meeting,
    status: admission.status,
    startedAt: admission.startedAt,
    admissionCount: admission.admissionCount,
    updatedAt: admission.updatedAt,
  };

  let renewalTimer: ReturnType<typeof setInterval> | undefined;
  let resolveResponseFinished!: () => void;
  let responseClosedBeforeHeaders = false;
  const stopRenewals = () => {
    if (renewalTimer !== undefined) {
      clearInterval(renewalTimer);
      renewalTimer = undefined;
    }
    resolveResponseFinished();
  };
  const responseFinished = new Promise<void>((resolve) => {
    resolveResponseFinished = resolve;
  });
  const handleResponseClose = () => {
    if (!res.headersSent) {
      responseClosedBeforeHeaders = true;
    }
    stopRenewals();
  };
  res.once('finish', stopRenewals);
  res.once('close', handleResponseClose);

  let admissionCommitted = false;
  let commitReceipt: { previousTokenExpiresAt: Date | null } | undefined;
  let tokenExpiresAt: Date | undefined;
  try {
    if (res.destroyed) {
      return;
    }

    renewalTimer = setInterval(() => {
      void renewMeetingAdmission(admission.id)
        .then((renewed) => {
          if (!renewed) {
            console.error(
              `Meeting admission reservation ${admission.id} expired before renewal.`,
            );
          }
        })
        .catch((error: unknown) => {
          console.error(
            `Failed to renew meeting admission ${admission.id}:`,
            error,
          );
        });
    }, 3_000);

    const roomName = activeMeeting.livekitRoomName;
    if (!roomName) {
      throw new Error(`Meeting ${activeMeeting.id} has no LiveKit room name.`);
    }

    const [currentMembership] = await db
      .select({ role: groupMemberships.role })
      .from(groupMemberships)
      .where(
        and(
          eq(groupMemberships.groupId, meeting.groupId),
          eq(groupMemberships.userId, user.id),
        ),
      )
      .limit(1);
    if (!currentMembership) {
      res.status(403).json({ error: 'You do not have access to this meeting group.' });
      return;
    }

    const isHost =
      currentMembership.role === 'OWNER' || currentMembership.role === 'MANAGER';
    const token = await createMeetingAccessToken({
      roomName,
      participantIdentity: user.id,
      participantName: user.displayName,
      isHost,
    });

    tokenExpiresAt = new Date(Date.now() + meetingAccessTokenTtlMs + 60_000);
    if (res.destroyed || res.writableEnded) {
      return;
    }

    commitReceipt = await commitMeetingAdmission(
      admission.id,
      user.id,
      tokenExpiresAt,
      isHost,
    );
    if (!commitReceipt) {
      const [currentMeeting] = await db
        .select({ expiresAt: meetings.expiresAt })
        .from(meetings)
        .where(eq(meetings.id, meeting.id))
        .limit(1);
      if (currentMeeting?.expiresAt && new Date() >= currentMeeting.expiresAt) {
        res.status(410).json({ error: 'This meeting has passed its close time.' });
        return;
      }
      throw new Error(`Meeting admission reservation ${admission.id} expired.`);
    }

    admissionCommitted = true;
    if (
      activeMeeting.recordAudio &&
      !meeting.egressId &&
      !activeEgressStarts.has(activeMeeting.id)
    ) {
      activeEgressStarts.add(activeMeeting.id);
      void startRoomCompositeEgress(roomName, activeMeeting.id)
        .then(async (egressId) => {
          if (!egressId) {
            return;
          }
          await db.execute(sql`
            UPDATE ${meetings}
            SET egress_id = ${egressId}, updated_at = clock_timestamp()
            WHERE ${meetings.id} = ${activeMeeting.id}
              AND ${meetings.egressId} IS NULL
          `);
        })
        .catch((error: unknown) => {
          console.error(
            `Failed to start LiveKit room composite egress for meeting ${activeMeeting.id}:`,
            error,
          );
        })
        .finally(() => {
          activeEgressStarts.delete(activeMeeting.id);
        });
    }

    if (res.destroyed || res.writableEnded || responseClosedBeforeHeaders) {
      return;
    }
    res.json({ token, livekitUrl, meeting: omitAdmissionCount(activeMeeting) });
    await responseFinished;
  } finally {
    stopRenewals();
    res.off('finish', stopRenewals);
    res.off('close', handleResponseClose);
    if (
      responseClosedBeforeHeaders &&
      admissionCommitted &&
      commitReceipt &&
      tokenExpiresAt
    ) {
      try {
        await rollbackMeetingAdmissionCommit(
          admission.id,
          user.id,
          tokenExpiresAt,
          commitReceipt.previousTokenExpiresAt,
        );
        admissionCommitted = false;
      } catch (error) {
        console.error(
          `Failed to roll back abandoned meeting admission ${admission.id}:`,
          error,
        );
      }
    }
    await releaseMeetingAdmission(admission.id, !admissionCommitted);
  }
}

async function revokeAndDeleteMeetingRoom(
  meetingId: string,
  roomName: string | null,
): Promise<void> {
  if (!roomName) {
    return;
  }

  const issuedTokens = await db
    .select({ participantIdentity: meetingAccessTokenIssuances.participantIdentity })
    .from(meetingAccessTokenIssuances)
    .where(eq(meetingAccessTokenIssuances.meetingId, meetingId));

  let revokeFailed = false;
  let revokeError: unknown;
  try {
    await revokeMeetingAccessTokens(
      roomName,
      issuedTokens.map(({ participantIdentity }) => participantIdentity),
    );
  } catch (error) {
    revokeFailed = true;
    revokeError = error;
  }

  await deleteLiveKitRoom(roomName);
  if (revokeFailed) {
    throw revokeError;
  }
}

export async function endMeeting(req: Request, res: Response): Promise<void> {
  const requestedMeeting = req.meeting!;
  const endRequestId = randomUUID();
  let endedMeeting = requestedMeeting;
  let shouldAnnounceEnded = false;

  if (requestedMeeting.status !== 'ENDED') {
    const [, transitionResult] = await db.batch([
      db.execute(sql`
        SELECT ${meetings.id}
        FROM ${meetings}
        WHERE ${meetings.id} = ${requestedMeeting.id}
        FOR UPDATE
      `),
      db.execute<{
        id: string;
        groupId: string;
        title: string;
        livekitRoomName: string | null;
        startedAt: string | null;
        endedAt: string;
        shutdownAt: string;
        updatedAt: string;
      }>(sql`
        WITH end_time AS MATERIALIZED (
          SELECT clock_timestamp() AS ended_at
        ),
        ended_meeting AS (
          UPDATE ${meetings}
          SET
            status = 'ENDED',
            ended_at = end_time.ended_at,
            shutdown_at = COALESCE(${meetings.shutdownAt}, end_time.ended_at),
            updated_at = end_time.ended_at
          FROM end_time
          WHERE
            ${meetings.id} = ${requestedMeeting.id}
            AND ${meetings.status} IN ('SCHEDULED', 'LIVE', 'ENDING', 'CANCELLED')
          RETURNING
            ${meetings.id} AS id,
            ${meetings.groupId} AS "groupId",
            ${meetings.title} AS title,
            ${meetings.livekitRoomName} AS "livekitRoomName",
            ${meetings.startedAt} AS "startedAt",
            ${meetings.endedAt} AS "endedAt",
            ${meetings.shutdownAt} AS "shutdownAt",
            ${meetings.updatedAt} AS "updatedAt"
        ),
        audit AS (
          INSERT INTO ${auditLogs} ("group_id", "actor_id", "action", "metadata")
          SELECT
            "groupId",
            ${req.user!.id},
            'MEETING_ENDED',
            jsonb_build_object('meetingId', id, 'endRequestId', ${endRequestId}::text)
          FROM ended_meeting
          RETURNING "id"
        )
        SELECT ended_meeting.* FROM ended_meeting CROSS JOIN audit
      `),
      db.execute(sql`
        UPDATE ${attendanceLogs} AS attendance
        SET
          "left_at" = ${meetings.shutdownAt},
          "left_at_inferred" = true,
          "duration_seconds" = GREATEST(
            0,
            FLOOR(EXTRACT(EPOCH FROM (${meetings.shutdownAt} - attendance."joined_at")))::int
          )
        FROM ${meetings}
        WHERE
          attendance."meeting_id" = ${meetings.id}
          AND ${meetings.id} = ${requestedMeeting.id}
          AND ${meetings.status} = 'ENDED'
          AND attendance."left_at" IS NULL
          AND EXISTS (
            SELECT 1
            FROM ${auditLogs}
            WHERE ${auditLogs.action} = 'MEETING_ENDED'
              AND ${auditLogs.actorId} = ${req.user!.id}
              AND ${auditLogs.metadata}->>'endRequestId' = ${endRequestId}
          )
      `),
    ]);
    const [updatedMeeting] = transitionResult.rows;

    if (updatedMeeting) {
      endedMeeting = {
        ...requestedMeeting,
        ...updatedMeeting,
        startedAt: updatedMeeting.startedAt
          ? new Date(updatedMeeting.startedAt)
          : null,
        endedAt: new Date(updatedMeeting.endedAt),
        shutdownAt: new Date(updatedMeeting.shutdownAt),
        updatedAt: new Date(updatedMeeting.updatedAt),
        status: 'ENDED',
      };
      shouldAnnounceEnded = true;
    } else {
      const [currentMeeting] = await db
        .select()
        .from(meetings)
        .where(eq(meetings.id, requestedMeeting.id))
        .limit(1);
      if (!currentMeeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (currentMeeting.status !== 'ENDED') {
        res.status(409).json({ error: 'Meeting state changed while it was ending.' });
        return;
      }
      endedMeeting = currentMeeting;
    }
  }

  const [group] = await db
    .select({ telegramChatId: telegramGroups.telegramGroupId })
    .from(telegramGroups)
    .where(eq(telegramGroups.id, endedMeeting.groupId))
    .limit(1);
  if (!group) {
    res.status(404).json({ error: 'Meeting group not found.' });
    return;
  }

  let roomCleanupError: unknown;
  if (endedMeeting.egressId) {
    try {
      await stopLiveKitEgress(endedMeeting.egressId);
    } catch (error) {
      console.error(
        `Failed to stop LiveKit egress ${endedMeeting.egressId} for meeting ${endedMeeting.id}:`,
        error,
      );
    }
  }
  try {
    await revokeAndDeleteMeetingRoom(
      endedMeeting.id,
      endedMeeting.livekitRoomName,
    );
  } catch (error) {
    roomCleanupError = error;
    console.error(`Failed to disconnect LiveKit room for meeting ${endedMeeting.id}:`, error);
  }

  if (shouldAnnounceEnded) {
    await announceMeetingEndedToGroup(group.telegramChatId, endedMeeting.title);
  }

  if (roomCleanupError) {
    res.status(502).json({
      error: 'The meeting ended, but its LiveKit room could not be fully disconnected. Retry ending the meeting.',
    });
    return;
  }

  res.json({ meeting: omitAdmissionCount(endedMeeting) });
}

export async function getMeetingAttendance(req: Request, res: Response): Promise<void> {
  const attendance = await db
    .select({
      userId: attendanceLogs.userId,
      displayName: users.displayName,
      telegramUsername: users.telegramUsername,
      avatarUrl: users.avatarUrl,
      participantName: attendanceLogs.participantName,
      joinedAt: attendanceLogs.joinedAt,
      leftAt: attendanceLogs.leftAt,
      durationSeconds: sql<number>`COALESCE(
        ${attendanceLogs.durationSeconds},
        GREATEST(
          0,
          FLOOR(
            EXTRACT(
              EPOCH FROM (
                COALESCE(${attendanceLogs.leftAt}, NOW()) - ${attendanceLogs.joinedAt}
              )
            )
          )::int
        )
      )`,
    })
    .from(attendanceLogs)
    .leftJoin(users, eq(attendanceLogs.userId, users.id))
    .where(eq(attendanceLogs.meetingId, req.meeting!.id))
    .orderBy(desc(attendanceLogs.joinedAt));

  res.json({ attendance });
}