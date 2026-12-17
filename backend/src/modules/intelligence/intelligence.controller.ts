import type { Request, Response } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.js';
import { actionItems, meetingArtifacts } from '../../db/schema/intelligence.schema.js';
import { attendanceLogs, meetings, sharedFiles } from '../../db/schema/meetings.schema.js';
import { groupMemberships, users } from '../../db/schema/users.schema.js';
import {
  assertAiProviderConfigured,
  createTextEmbedding,
  processMeetingWithAI,
} from '../../services/ai.service.js';
import {
  groupIdParamsSchema,
  meetingSearchQuerySchema,
  meetingIdParamsSchema,
  processMeetingWithAiSchema,
  taskIdParamsSchema,
  updateActionItemSchema,
} from './intelligence.schema.js';

async function getAccessibleMeeting(meetingId: string, userId: string) {
  const [meeting] = await db
    .select({ id: meetings.id, groupId: meetings.groupId })
    .from(meetings)
    .innerJoin(
      groupMemberships,
      and(
        eq(groupMemberships.groupId, meetings.groupId),
        eq(groupMemberships.userId, userId),
      ),
    )
    .where(eq(meetings.id, meetingId))
    .limit(1);
  return meeting;
}

async function getAccessibleGroup(groupId: string, userId: string): Promise<boolean> {
  const [membership] = await db
    .select({ id: groupMemberships.id })
    .from(groupMemberships)
    .where(and(
      eq(groupMemberships.groupId, groupId),
      eq(groupMemberships.userId, userId),
    ))
    .limit(1);
  return Boolean(membership);
}

export async function processMeetingWithAi(req: Request, res: Response): Promise<void> {
  const parsedParams = meetingIdParamsSchema.safeParse({ meetingId: req.params.id });
  const parsedBody = processMeetingWithAiSchema.safeParse(req.body ?? {});
  if (!parsedParams.success || !parsedBody.success) {
    res.status(400).json({ error: 'Provide a valid meeting ID and recording URL or transcript notes.' });
    return;
  }

  try {
    assertAiProviderConfigured();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'AI provider is not configured.';
    res.status(503).json({ error: message });
    return;
  }

  const effectiveMediaUrl = parsedBody.data.mediaUrl ?? parsedBody.data.audioUrl ?? null;
  const [artifact] = await db
    .insert(meetingArtifacts)
    .values({
      meetingId: parsedParams.data.meetingId,
      status: 'PROCESSING',
      audioCloudinaryUrl: effectiveMediaUrl,
    })
    .onConflictDoUpdate({
      target: meetingArtifacts.meetingId,
      set: {
        status: 'PROCESSING',
        audioCloudinaryUrl: effectiveMediaUrl,
        updatedAt: new Date(),
      },
    })
    .returning();

  void processMeetingWithAI({
    meetingId: parsedParams.data.meetingId,
    actorId: req.user!.id,
    ...parsedBody.data,
  }).catch((error: unknown) => {
    console.error(`AI meeting processing failed for ${parsedParams.data.meetingId}:`, error);
  });

  res.status(202).json({ artifact, started: true });
}

export async function getMeetingSummary(req: Request, res: Response): Promise<void> {
  const parsedParams = meetingIdParamsSchema.safeParse({ meetingId: req.params.id });
  if (!parsedParams.success) {
    res.status(400).json({ error: 'Invalid meeting ID.' });
    return;
  }
  const meeting = await getAccessibleMeeting(parsedParams.data.meetingId, req.user!.id);
  if (!meeting) {
    res.status(403).json({ error: 'You do not have access to this meeting.' });
    return;
  }

  const [meetingRecord] = await db
    .select()
    .from(meetings)
    .where(eq(meetings.id, meeting.id))
    .limit(1);
  const [artifact] = await db
    .select()
    .from(meetingArtifacts)
    .where(eq(meetingArtifacts.meetingId, meeting.id))
    .limit(1);
  const [tasks, files, attendance] = await Promise.all([
    db
      .select({
        id: actionItems.id,
        meetingId: actionItems.meetingId,
        artifactId: actionItems.artifactId,
        assigneeId: actionItems.assigneeId,
        title: actionItems.title,
        description: actionItems.description,
        status: actionItems.status,
        dueAt: actionItems.dueAt,
        completedAt: actionItems.completedAt,
        createdAt: actionItems.createdAt,
        updatedAt: actionItems.updatedAt,
        assigneeName: users.displayName,
      })
      .from(actionItems)
      .leftJoin(users, eq(actionItems.assigneeId, users.id))
      .where(eq(actionItems.meetingId, meeting.id))
      .orderBy(desc(actionItems.createdAt)),
    db
      .select({
        id: sharedFiles.id,
        meetingId: sharedFiles.meetingId,
        uploadedById: sharedFiles.uploadedById,
        fileName: sharedFiles.fileName,
        fileUrl: sharedFiles.fileUrl,
        cloudinaryPublicId: sharedFiles.cloudinaryPublicId,
        contentType: sharedFiles.contentType,
        sizeBytes: sharedFiles.sizeBytes,
        createdAt: sharedFiles.createdAt,
        uploaderName: users.displayName,
      })
      .from(sharedFiles)
      .leftJoin(users, eq(sharedFiles.uploadedById, users.id))
      .where(eq(sharedFiles.meetingId, meeting.id))
      .orderBy(desc(sharedFiles.createdAt)),
    db
      .select({
        id: attendanceLogs.id,
        userId: attendanceLogs.userId,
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
        displayName: users.displayName,
        telegramUsername: users.telegramUsername,
        avatarUrl: users.avatarUrl,
      })
      .from(attendanceLogs)
      .leftJoin(users, eq(attendanceLogs.userId, users.id))
      .where(eq(attendanceLogs.meetingId, meeting.id))
      .orderBy(attendanceLogs.joinedAt),
  ]);
  res.json({
    meeting: meetingRecord,
    meeting_artifacts: artifact ?? null,
    action_items: tasks,
    shared_files: files,
    attendance_logs: attendance,
  });
}

export async function searchMeetings(req: Request, res: Response): Promise<void> {
  const parsed = meetingSearchQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'A valid groupId and search query are required.' });
    return;
  }
  if (!(await getAccessibleGroup(parsed.data.groupId, req.user!.id))) {
    res.status(403).json({ error: 'You do not have access to this group.' });
    return;
  }

  try {
    const embedding = await createTextEmbedding(parsed.data.q);
    const results = await db.execute<{
      meetingId: string;
      title: string;
      scheduledAt: Date;
      summaryMd: string | null;
      snippet: string | null;
      distance: number;
    }>(sql`
      SELECT
        ${meetingArtifacts.meetingId} AS "meetingId",
        ${meetings.title} AS "title",
        ${meetings.scheduledAt} AS "scheduledAt",
        ${meetingArtifacts.summaryMd} AS "summaryMd",
        LEFT(COALESCE(${meetingArtifacts.summaryMd}, ${meetingArtifacts.transcriptJson}->>'text', ''), 360) AS "snippet",
        ${meetingArtifacts.embedding} <=> ${JSON.stringify(embedding)}::vector AS "distance"
      FROM ${meetingArtifacts}
      INNER JOIN ${meetings} ON ${meetings.id} = ${meetingArtifacts.meetingId}
      WHERE ${meetings.groupId} = ${parsed.data.groupId}::uuid
        AND ${meetingArtifacts.embedding} IS NOT NULL
      ORDER BY ${meetingArtifacts.embedding} <=> ${JSON.stringify(embedding)}::vector
      LIMIT 10
    `);
    res.json({ results: results.rows });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not search meetings.';
    if (message.includes('not configured')) {
      res.status(503).json({ error: message });
      return;
    }
    console.error(`Meeting semantic search failed for group ${parsed.data.groupId}:`, error);
    res.status(502).json({ error: message });
  }
}

export async function listGroupTasks(req: Request, res: Response): Promise<void> {
  const parsedParams = groupIdParamsSchema.safeParse({
    groupId: req.params.groupId ?? req.query.groupId,
  });
  if (!parsedParams.success) {
    res.status(400).json({ error: 'Invalid group ID.' });
    return;
  }
  if (!(await getAccessibleGroup(parsedParams.data.groupId, req.user!.id))) {
    res.status(403).json({ error: 'You do not have access to this group.' });
    return;
  }

  const status = typeof req.query.status === 'string'
    ? z.enum(['OPEN', 'IN_PROGRESS', 'DONE', 'UNRESOLVED']).safeParse(req.query.status)
    : null;
  if (status && !status.success) {
    res.status(400).json({ error: 'Invalid task status.' });
    return;
  }
  const assigneeId = typeof req.query.assigneeId === 'string'
    ? z.string().uuid().safeParse(req.query.assigneeId)
    : null;
  if (assigneeId && !assigneeId.success) {
    res.status(400).json({ error: 'Invalid assignee ID.' });
    return;
  }

  const conditions = [eq(meetings.groupId, parsedParams.data.groupId)];
  if (status?.success) {
    conditions.push(eq(actionItems.status, status.data));
  }
  if (assigneeId?.success) {
    conditions.push(eq(actionItems.assigneeId, assigneeId.data));
  }

  const tasks = await db
    .select({
      id: actionItems.id,
      meetingId: actionItems.meetingId,
      title: actionItems.title,
      description: actionItems.description,
      status: actionItems.status,
      dueAt: actionItems.dueAt,
      assigneeId: actionItems.assigneeId,
      assigneeName: users.displayName,
      meetingTitle: meetings.title,
      createdAt: actionItems.createdAt,
      updatedAt: actionItems.updatedAt,
    })
    .from(actionItems)
    .innerJoin(meetings, eq(actionItems.meetingId, meetings.id))
    .leftJoin(users, eq(actionItems.assigneeId, users.id))
    .where(and(...conditions))
    .orderBy(desc(actionItems.updatedAt));
  res.json({ tasks });
}

export async function updateTask(req: Request, res: Response): Promise<void> {
  const parsedParams = taskIdParamsSchema.safeParse(req.params);
  const parsedBody = updateActionItemSchema.safeParse(req.body);
  if (!parsedParams.success || !parsedBody.success) {
    res.status(400).json({ error: 'Invalid task update.' });
    return;
  }

  const [task] = await db
    .select({ meetingGroupId: meetings.groupId })
    .from(actionItems)
    .innerJoin(meetings, eq(actionItems.meetingId, meetings.id))
    .where(eq(actionItems.id, parsedParams.data.taskId))
    .limit(1);
  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  if (!(await getAccessibleGroup(task.meetingGroupId, req.user!.id))) {
    res.status(403).json({ error: 'You do not have access to this task.' });
    return;
  }
  if (parsedBody.data.assigneeId) {
    const [assignee] = await db
      .select({ id: groupMemberships.id })
      .from(groupMemberships)
      .where(and(
        eq(groupMemberships.groupId, task.meetingGroupId),
        eq(groupMemberships.userId, parsedBody.data.assigneeId),
      ))
      .limit(1);
    if (!assignee) {
      res.status(400).json({ error: 'Assignee must be a member of this group.' });
      return;
    }
  }

  const [updated] = await db
    .update(actionItems)
    .set({
      ...(parsedBody.data.status ? { status: parsedBody.data.status } : {}),
      ...(parsedBody.data.assigneeId !== undefined
        ? { assigneeId: parsedBody.data.assigneeId }
        : {}),
      ...(parsedBody.data.dueAt !== undefined
        ? { dueAt: parsedBody.data.dueAt ? new Date(parsedBody.data.dueAt) : null }
        : parsedBody.data.dueDate !== undefined
          ? { dueAt: parsedBody.data.dueDate ? new Date(parsedBody.data.dueDate) : null }
        : {}),
      ...(parsedBody.data.status
        ? { completedAt: parsedBody.data.status === 'DONE' ? new Date() : null }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(actionItems.id, parsedParams.data.taskId))
    .returning();
  res.json({ task: updated });
}