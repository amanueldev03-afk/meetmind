import { z } from 'zod';

export const meetingIdParamsSchema = z.object({
  meetingId: z.string().uuid(),
});

export const processMeetingWithAiSchema = z.object({
  mediaUrl: z.string().url().max(2048).optional(),
  mediaMimeType: z.string().trim().min(1).max(255).optional(),
  audioUrl: z.string().url().max(2048).optional(),
  manualTranscript: z.string().trim().min(10).optional(),
}).refine(
  (value) => Boolean(value.mediaUrl || value.audioUrl || value.manualTranscript),
  { message: 'Provide a recording URL or transcript notes.' },
);

export const meetingSearchQuerySchema = z.object({
  groupId: z.string().uuid(),
  q: z.string().trim().min(2).max(500),
});

export const groupIdParamsSchema = z.object({
  groupId: z.string().uuid(),
});

export const taskIdParamsSchema = z.object({
  taskId: z.string().uuid(),
});

export const updateActionItemSchema = z.object({
  status: z.enum(['OPEN', 'IN_PROGRESS', 'DONE', 'UNRESOLVED']).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  dueAt: z.string().datetime().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
}).refine(
  (value) =>
    value.status !== undefined ||
    value.assigneeId !== undefined ||
    value.dueAt !== undefined ||
    value.dueDate !== undefined,
  { message: 'Provide at least one task field to update.' },
);