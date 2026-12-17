import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { stat, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { FileState, GoogleGenAI, Type, createPartFromUri, type Schema } from '@google/genai';
import OpenAI from 'openai';
import { zodResponseFormat } from 'openai/helpers/zod';
import { and, desc, eq, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import { auditLogs } from '../db/schema/audit.schema.js';
import { actionItems, meetingArtifacts } from '../db/schema/intelligence.schema.js';
import { attendanceLogs, meetings, sharedFiles } from '../db/schema/meetings.schema.js';
import { groupMemberships, telegramGroups, users } from '../db/schema/users.schema.js';
import { postMeetingSummaryToGroup } from './telegram.service.js';

const GEMINI_MULTIMODAL_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001';
const EMBEDDING_DIMENSIONS = 1536;
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const GEMINI_FILE_POLL_INTERVAL_MS = 2_000;
const GEMINI_FILE_POLL_TIMEOUT_MS = 180_000;

const meetingResultSchema = z.object({
  transcriptText: z.string(),
  summaryMd: z.string(),
  visualInsights: z.array(z.object({
    timestamp: z.string(),
    topic: z.string(),
    visualDescription: z.string(),
  })),
  participantContributions: z.array(z.object({
    userName: z.string(),
    spokenSummary: z.string(),
    visualOrDemoActions: z.string(),
    assignedTasksCount: z.number().int().nonnegative(),
  })),
  decisions: z.array(z.object({
    title: z.string(),
    rationale: z.string(),
  })),
  actionItems: z.array(z.object({
    title: z.string().trim().min(1).max(300),
    assigneeName: z.string().nullable(),
    dueDateIso: z.string().nullable(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH']),
  })),
  carriedOverUpdates: z.array(z.object({
    title: z.string(),
    statusNote: z.string(),
  })),
});

export type MeetingAiResult = z.infer<typeof meetingResultSchema>;

const geminiMeetingResponseSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    transcriptText: {
      type: Type.STRING,
      description:
        'Full speaker-attributed transcript with timestamps ([MM:SS] Speaker: ...) plus [Visual / Screen Share] notes describing slides, code, diagrams, or demos shown on screen.',
    },
    summaryMd: {
      type: Type.STRING,
      description:
        'Comprehensive Markdown executive summary combining spoken discussions AND visual content shown on screen.',
    },
    visualInsights: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          timestamp: { type: Type.STRING },
          topic: { type: Type.STRING },
          visualDescription: { type: Type.STRING },
        },
        required: ['timestamp', 'topic', 'visualDescription'],
      },
    },
    participantContributions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          userName: { type: Type.STRING },
          spokenSummary: { type: Type.STRING },
          visualOrDemoActions: { type: Type.STRING },
          assignedTasksCount: { type: Type.INTEGER },
        },
        required: ['userName', 'spokenSummary', 'visualOrDemoActions', 'assignedTasksCount'],
      },
    },
    decisions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          rationale: { type: Type.STRING },
        },
        required: ['title', 'rationale'],
      },
    },
    actionItems: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          assigneeName: { type: Type.STRING, nullable: true },
          dueDateIso: { type: Type.STRING, nullable: true },
          priority: {
            type: Type.STRING,
            enum: ['LOW', 'MEDIUM', 'HIGH'],
          },
        },
        required: ['title', 'assigneeName', 'dueDateIso', 'priority'],
      },
    },
    carriedOverUpdates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          statusNote: { type: Type.STRING },
        },
        required: ['title', 'statusNote'],
      },
    },
  },
  required: [
    'transcriptText',
    'summaryMd',
    'visualInsights',
    'participantContributions',
    'decisions',
    'actionItems',
    'carriedOverUpdates',
  ],
};

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }
  return new GoogleGenAI({ apiKey });
}

function getOpenAIFallbackClient(): OpenAI | null {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }
  return new OpenAI({ apiKey });
}

export function assertAiProviderConfigured(): void {
  if (!getGeminiClient() && !getOpenAIFallbackClient()) {
    throw new Error('AI provider is not configured (set GEMINI_API_KEY or OPENAI_API_KEY).');
  }
}

function normalizeEmbedding(values: number[]): number[] {
  let sumSquares = 0;
  for (const value of values) {
    sumSquares += value * value;
  }
  const norm = Math.sqrt(sumSquares);
  if (norm === 0) {
    return values;
  }
  return values.map((value) => value / norm);
}

function inferMediaExtension(mimeType: string, mediaUrl: string): string {
  const normalizedMime = mimeType.split(';', 1)[0].trim().toLowerCase();
  if (normalizedMime.includes('webm')) return '.webm';
  if (normalizedMime.includes('mp4')) return '.mp4';
  if (normalizedMime.includes('wav')) return '.wav';
  if (normalizedMime.includes('ogg')) return '.ogg';
  if (normalizedMime.includes('mpeg') || normalizedMime.includes('mp3')) return '.mp3';
  const urlExt = path.extname(new URL(mediaUrl).pathname).toLowerCase();
  return urlExt || '.webm';
}

function resolveMimeType(
  explicitMimeType: string | undefined,
  headerContentType: string | null,
  mediaUrl: string,
): string {
  const candidate = (explicitMimeType || headerContentType || '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase();
  if (candidate && candidate !== 'application/octet-stream') {
    return candidate;
  }
  const ext = path.extname(new URL(mediaUrl).pathname).toLowerCase();
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.ogg') return 'audio/ogg';
  return 'audio/mpeg';
}

async function downloadMediaToTempFile(
  mediaUrl: string,
  explicitMimeType?: string,
): Promise<{ filePath: string; mimeType: string; sizeBytes: number }> {
  const parsedUrl = new URL(mediaUrl);
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) {
    throw new Error('Media URLs must use HTTPS and cannot include credentials.');
  }

  const response = await fetch(parsedUrl, { redirect: 'error' });
  if (!response.ok) {
    throw new Error(`Could not download meeting media (${response.status}).`);
  }

  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_MEDIA_BYTES) {
    throw new Error('Meeting recording exceeds the 100 MB processing limit.');
  }
  if (!response.body) {
    throw new Error('Could not read the meeting media response.');
  }

  const mimeType = resolveMimeType(
    explicitMimeType,
    response.headers.get('content-type'),
    mediaUrl,
  );
  const ext = inferMediaExtension(mimeType, mediaUrl);
  const tempFilePath = path.join(os.tmpdir(), `meetmind-${randomUUID()}${ext}`);

  let downloadedBytes = 0;
  const reader = response.body.getReader();
  const nodeStream = new Readable({
    async read() {
      try {
        const { done, value } = await reader.read();
        if (done) {
          this.push(null);
          return;
        }
        downloadedBytes += value.byteLength;
        if (downloadedBytes > MAX_MEDIA_BYTES) {
          await reader.cancel();
          this.destroy(new Error('Meeting recording exceeds the 100 MB processing limit.'));
          return;
        }
        this.push(Buffer.from(value));
      } catch (error) {
        this.destroy(error instanceof Error ? error : new Error('Media download failed.'));
      }
    },
  });

  try {
    await pipeline(nodeStream, createWriteStream(tempFilePath));
    const fileStats = await stat(tempFilePath);
    if (fileStats.size === 0) {
      throw new Error('Downloaded meeting recording is empty.');
    }
    return {
      filePath: tempFilePath,
      mimeType,
      sizeBytes: fileStats.size,
    };
  } catch (error) {
    await unlink(tempFilePath).catch(() => {});
    throw error;
  }
}

async function waitForGeminiFileActive(
  ai: GoogleGenAI,
  fileName: string,
): Promise<Awaited<ReturnType<typeof ai.files.get>>> {
  const deadline = Date.now() + GEMINI_FILE_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const file = await ai.files.get({ name: fileName });
    if (file.state === FileState.ACTIVE) {
      return file;
    }
    if (file.state === FileState.FAILED) {
      throw new Error(file.error?.message || 'Gemini failed to process the uploaded media file.');
    }
    await new Promise((resolve) => setTimeout(resolve, GEMINI_FILE_POLL_INTERVAL_MS));
  }
  throw new Error('Timed out waiting for Gemini to process the meeting recording.');
}

export async function createTextEmbedding(text: string): Promise<number[]> {
  const gemini = getGeminiClient();
  if (gemini) {
    const result = await gemini.models.embedContent({
      model: GEMINI_EMBEDDING_MODEL,
      contents: text.slice(0, 30_000),
      config: { outputDimensionality: EMBEDDING_DIMENSIONS },
    });
    const embedding = result.embeddings?.[0]?.values;
    if (!embedding || embedding.length !== EMBEDDING_DIMENSIONS) {
      throw new Error('Gemini did not return a valid 1536-dimensional embedding.');
    }
    return normalizeEmbedding(embedding);
  }

  const openai = getOpenAIFallbackClient();
  if (!openai) {
    throw new Error('AI provider is not configured (set GEMINI_API_KEY or OPENAI_API_KEY).');
  }
  const result = await openai.embeddings.create({
    model: 'text-embedding-3-small',
    input: text.slice(0, 30_000),
    dimensions: EMBEDDING_DIMENSIONS,
  });
  const embedding = result.data[0]?.embedding;
  if (!embedding || embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error('OpenAI did not return a valid 1536-dimensional embedding.');
  }
  return embedding;
}

export async function processMeetingWithAI(params: {
  meetingId: string;
  actorId?: string | null;
  mediaUrl?: string;
  mediaMimeType?: string;
  audioUrl?: string;
  manualTranscript?: string;
}): Promise<{
  artifact: typeof meetingArtifacts.$inferSelect;
  actionItems: Array<typeof actionItems.$inferSelect>;
}> {
  assertAiProviderConfigured();
  const effectiveMediaUrl = params.mediaUrl?.trim() || params.audioUrl?.trim() || undefined;
  const manualTranscript = params.manualTranscript?.trim() || undefined;
  if (!effectiveMediaUrl && !manualTranscript) {
    throw new Error('Provide a meeting recording URL or at least 10 characters of meeting notes.');
  }

  const [meeting] = await db
    .select({
      id: meetings.id,
      groupId: meetings.groupId,
      title: meetings.title,
      agenda: meetings.description,
      seriesId: meetings.seriesId,
      scheduledAt: meetings.scheduledAt,
      startedAt: meetings.startedAt,
      endedAt: meetings.endedAt,
    })
    .from(meetings)
    .where(eq(meetings.id, params.meetingId))
    .limit(1);
  if (!meeting) {
    throw new Error('Meeting not found.');
  }

  const [group] = await db
    .select({ telegramChatId: telegramGroups.telegramGroupId })
    .from(telegramGroups)
    .where(eq(telegramGroups.id, meeting.groupId))
    .limit(1);

  const [artifactInProgress] = await db
    .insert(meetingArtifacts)
    .values({
      meetingId: meeting.id,
      status: 'PROCESSING',
      audioCloudinaryUrl: effectiveMediaUrl ?? null,
    })
    .onConflictDoUpdate({
      target: meetingArtifacts.meetingId,
      set: {
        status: 'PROCESSING',
        audioCloudinaryUrl: effectiveMediaUrl ?? null,
        updatedAt: new Date(),
      },
    })
    .returning();

  let tempFilePath: string | undefined;
  let uploadedGeminiFileName: string | undefined;
  const gemini = getGeminiClient();

  try {
    const [members, attendance, files, carriedOverTasks] = await Promise.all([
      db
        .select({
          userId: groupMemberships.userId,
          displayName: users.displayName,
          telegramUsername: users.telegramUsername,
        })
        .from(groupMemberships)
        .innerJoin(users, eq(groupMemberships.userId, users.id))
        .where(eq(groupMemberships.groupId, meeting.groupId)),
      db
        .select({
          userId: attendanceLogs.userId,
          displayName: users.displayName,
          telegramUsername: users.telegramUsername,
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
        .where(eq(attendanceLogs.meetingId, meeting.id))
        .orderBy(attendanceLogs.joinedAt),
      db
        .select({
          fileName: sharedFiles.fileName,
          contentType: sharedFiles.contentType,
          sizeBytes: sharedFiles.sizeBytes,
          createdAt: sharedFiles.createdAt,
          uploaderName: users.displayName,
        })
        .from(sharedFiles)
        .leftJoin(users, eq(sharedFiles.uploadedById, users.id))
        .where(eq(sharedFiles.meetingId, meeting.id))
        .orderBy(desc(sharedFiles.createdAt)),
      meeting.seriesId
        ? db
            .select({
              id: actionItems.id,
              title: actionItems.title,
              status: actionItems.status,
              description: actionItems.description,
              meetingTitle: meetings.title,
            })
            .from(actionItems)
            .innerJoin(meetings, eq(actionItems.meetingId, meetings.id))
            .where(and(
              eq(meetings.groupId, meeting.groupId),
              eq(meetings.seriesId, meeting.seriesId),
              ne(meetings.id, meeting.id),
              lt(meetings.scheduledAt, meeting.scheduledAt),
              ne(actionItems.status, 'DONE'),
            ))
            .orderBy(desc(actionItems.updatedAt))
        : Promise.resolve([]),
    ]);

    const attendanceSummary = attendance.map((entry) => ({
      name: entry.displayName ?? entry.participantName ?? 'Guest',
      telegramUsername: entry.telegramUsername,
      joinedAt: entry.joinedAt.toISOString(),
      leftAt: entry.leftAt ? entry.leftAt.toISOString() : null,
      durationSeconds: entry.durationSeconds,
    }));
    const sharedFileSummary = files.map((file) => ({
      fileName: file.fileName,
      contentType: file.contentType,
      uploaderName: file.uploaderName ?? 'Meeting participant',
      sharedAt: file.createdAt.toISOString(),
    }));

    const analysisPrompt = [
      'You are an expert multimodal meeting intelligence analyst watching and listening to a recorded team meeting.',
      'Watch all video frames and screen shares carefully AND listen to every spoken word like a human participant.',
      'Use the ground-truth attendance logs and shared files list below when attributing speakers, durations, and referenced files.',
      'Do not invent assignees, deadlines, decisions, or visual actions that are not observed in the recording/notes.',
      'Return strict JSON with:',
      '- transcriptText: Full speaker-attributed transcript with timestamps ([MM:SS] Speaker: ...) plus [Visual / Screen Share] notes describing slides, code, diagrams, or demos shown on screen.',
      '- summaryMd: Comprehensive Markdown executive summary combining spoken discussions AND visual content shown on screen.',
      '- visualInsights: Array of { timestamp, topic, visualDescription } summarizing everything shared or demonstrated on video/screen.',
      '- participantContributions: Array of { userName, spokenSummary, visualOrDemoActions, assignedTasksCount } detailing what each specific member said, showed, or did during the meeting.',
      '- decisions: Array of { title, rationale }.',
      '- actionItems: Array of { title, assigneeName, dueDateIso, priority } (dueDateIso must be ISO-8601 datetime only when explicitly stated, else null).',
      '- carriedOverUpdates: Array of { title, statusNote } describing the current status of unresolved earlier tasks.',
      '',
      `Meeting title: ${meeting.title}`,
      `Agenda: ${meeting.agenda ?? 'No agenda provided.'}`,
      `Group members: ${members.map((member) => member.displayName).join(', ') || 'None listed.'}`,
      `Ground-truth attendance logs: ${JSON.stringify(attendanceSummary)}`,
      `Shared files in this meeting: ${JSON.stringify(sharedFileSummary)}`,
      `Unresolved tasks from earlier meetings: ${JSON.stringify(carriedOverTasks.map(({ id, title, status, description, meetingTitle }) => ({ id, title, status, description, meetingTitle })))}`,
      ...(manualTranscript ? [`Manual transcript / notes:\n${manualTranscript}`] : []),
    ].join('\n');

    let extraction: MeetingAiResult;
    if (gemini) {
      const contentParts: Array<ReturnType<typeof createPartFromUri> | string> = [];
      if (effectiveMediaUrl) {
        const downloaded = await downloadMediaToTempFile(
          effectiveMediaUrl,
          params.mediaMimeType,
        );
        tempFilePath = downloaded.filePath;

        const uploaded = await gemini.files.upload({
          file: downloaded.filePath,
          config: { mimeType: downloaded.mimeType },
        });
        if (!uploaded.name) {
          throw new Error('Gemini Files API did not return a file name.');
        }
        uploadedGeminiFileName = uploaded.name;
        const activeFile = await waitForGeminiFileActive(gemini, uploaded.name);
        if (!activeFile.uri) {
          throw new Error('Gemini Files API did not return an active file URI.');
        }
        contentParts.push(
          createPartFromUri(activeFile.uri, activeFile.mimeType ?? downloaded.mimeType),
        );
      }

      await db
        .update(meetingArtifacts)
        .set({ status: 'SUMMARIZING', updatedAt: new Date() })
        .where(eq(meetingArtifacts.id, artifactInProgress.id));

      contentParts.push(analysisPrompt);

      const response = await gemini.models.generateContent({
        model: GEMINI_MULTIMODAL_MODEL,
        contents: contentParts,
        config: {
          responseMimeType: 'application/json',
          responseSchema: geminiMeetingResponseSchema,
        },
      });
      const rawJson = response.text?.trim();
      if (!rawJson) {
        throw new Error('Gemini did not return structured meeting intelligence.');
      }
      extraction = meetingResultSchema.parse(JSON.parse(rawJson));
      if (!extraction.transcriptText.trim() && manualTranscript) {
        extraction = { ...extraction, transcriptText: manualTranscript };
      }
    } else {
      const openai = getOpenAIFallbackClient();
      if (!openai) {
        throw new Error('AI provider is not configured (set GEMINI_API_KEY or OPENAI_API_KEY).');
      }
      if (!manualTranscript) {
        throw new Error(
          'Multimodal video/audio analysis requires GEMINI_API_KEY to be configured.',
        );
      }
      await db
        .update(meetingArtifacts)
        .set({ status: 'SUMMARIZING', updatedAt: new Date() })
        .where(eq(meetingArtifacts.id, artifactInProgress.id));

      const completion = await openai.chat.completions.parse({
        model: 'gpt-4o-mini',
        messages: [
          {
            role: 'system',
            content: 'Extract accurate structured meeting intelligence from the provided notes.',
          },
          { role: 'user', content: analysisPrompt },
        ],
        response_format: zodResponseFormat(meetingResultSchema, 'meeting_intelligence'),
      });
      const parsed = completion.choices[0]?.message.parsed;
      if (!parsed) {
        throw new Error('OpenAI did not return structured meeting intelligence.');
      }
      extraction = parsed;
    }

    const transcriptText = extraction.transcriptText.trim() || manualTranscript || '';
    if (!transcriptText) {
      throw new Error('No speech, visual notes, or transcript text was extracted.');
    }

    const meetingDurationSeconds =
      meeting.startedAt && meeting.endedAt
        ? Math.max(0, Math.round((meeting.endedAt.getTime() - meeting.startedAt.getTime()) / 1000))
        : attendance.reduce((maxSeconds, row) => Math.max(maxSeconds, row.durationSeconds), 0);
    const wordCount = transcriptText.split(/\s+/).filter(Boolean).length;
    const aiMinutesUsed =
      meetingDurationSeconds > 0
        ? Math.max(1, Math.ceil(meetingDurationSeconds / 60))
        : Math.max(1, Math.ceil(wordCount / 150));

    const embedding = await createTextEmbedding(`${extraction.summaryMd}\n\n${transcriptText}`);
    const [artifact] = await db
      .update(meetingArtifacts)
      .set({
        status: 'COMPLETED',
        transcriptJson: {
          text: transcriptText,
          speakerSegments: [],
        },
        summaryMd: extraction.summaryMd,
        decisionsJson: {
          decisions: extraction.decisions,
          visualInsights: extraction.visualInsights,
          participantContributions: extraction.participantContributions,
          carriedOverUpdates: extraction.carriedOverUpdates,
        },
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(meetingArtifacts.id, artifactInProgress.id))
      .returning();

    await db.execute(sql`
      UPDATE ${meetingArtifacts}
      SET embedding = ${JSON.stringify(embedding)}::vector
      WHERE id = ${artifact.id}::uuid
    `);
    const [completedArtifact] = await db
      .select()
      .from(meetingArtifacts)
      .where(eq(meetingArtifacts.id, artifact.id))
      .limit(1);
    if (!completedArtifact) {
      throw new Error('Could not load the completed meeting artifact.');
    }

    await db
      .delete(actionItems)
      .where(and(eq(actionItems.meetingId, meeting.id), eq(actionItems.artifactId, artifact.id)));

    const createdActionItems: Array<typeof actionItems.$inferSelect> = [];
    for (const item of extraction.actionItems) {
      const assigneeName = item.assigneeName?.trim().toLowerCase();
      const assignee = assigneeName
        ? members.find((member) =>
            member.displayName.toLowerCase() === assigneeName ||
            member.telegramUsername?.replace(/^@/, '').toLowerCase() === assigneeName.replace(/^@/, ''),
          )
        : undefined;
      const parsedDueDate = item.dueDateIso ? new Date(item.dueDateIso) : null;
      const carriedOver = carriedOverTasks.find(
        (task) => task.title.trim().toLowerCase() === item.title.trim().toLowerCase(),
      );
      const [created] = await db
        .insert(actionItems)
        .values({
          meetingId: meeting.id,
          artifactId: artifact.id,
          assigneeId: assignee?.userId ?? null,
          carriedOverFromId: carriedOver?.id ?? null,
          title: item.title,
          description: `Priority: ${item.priority}`,
          dueAt: parsedDueDate && !Number.isNaN(parsedDueDate.getTime()) ? parsedDueDate : null,
          status: 'OPEN',
        })
        .returning();
      if (!created) {
        throw new Error(`Could not create action item "${item.title}".`);
      }
      createdActionItems.push(created);
    }

    await db.batch([
      db
        .update(telegramGroups)
        .set({
          usedAiMinutes: sql`${telegramGroups.usedAiMinutes} + ${aiMinutesUsed}`,
          updatedAt: new Date(),
        })
        .where(eq(telegramGroups.id, meeting.groupId)),
      db.insert(auditLogs).values({
        groupId: meeting.groupId,
        actorId: params.actorId ?? null,
        action: 'AI_MEETING_PROCESSED',
        metadata: {
          meetingId: meeting.id,
          artifactId: completedArtifact.id,
          actionItemCount: createdActionItems.length,
          aiMinutesUsed,
        },
      }),
    ]);

    if (group) {
      await postMeetingSummaryToGroup(
        group.telegramChatId,
        meeting.title,
        extraction.summaryMd,
        createdActionItems,
      );
    }

    return { artifact: completedArtifact, actionItems: createdActionItems };
  } catch (error) {
    try {
      await db
        .update(meetingArtifacts)
        .set({ status: 'FAILED', updatedAt: new Date() })
        .where(eq(meetingArtifacts.id, artifactInProgress.id));
    } catch (statusError) {
      console.error(`Could not mark AI artifact failed for meeting ${meeting.id}:`, statusError);
    }
    throw error;
  } finally {
    if (tempFilePath) {
      await unlink(tempFilePath).catch(() => {});
    }
    if (gemini && uploadedGeminiFileName) {
      await gemini.files.delete({ name: uploadedGeminiFileName }).catch((deleteError: unknown) => {
        console.error(`Failed to delete Gemini file ${uploadedGeminiFileName}:`, deleteError);
      });
    }
  }
}
