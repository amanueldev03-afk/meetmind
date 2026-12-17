import { z } from 'zod';

const maximumDocumentSizeBytes = 25 * 1024 * 1024;
const maximumMediaSizeBytes = 100 * 1024 * 1024;

export const signUploadSchema = z.object({
  meetingId: z.string().uuid(),
});

export const sharedFileSchema = z.object({
  meetingId: z.string().uuid(),
  fileName: z.string().trim().min(1).max(255),
  fileUrl: z.string().url().max(2048),
  cloudinaryPublicId: z.string().trim().min(1).max(500),
  fileSizeBytes: z.coerce.number().int().nonnegative().max(maximumMediaSizeBytes),
  mimeType: z.string().trim().min(1).max(255),
}).superRefine((value, ctx) => {
  const normalizedMime = value.mimeType.split(';', 1)[0].trim().toLowerCase();
  const isMedia = normalizedMime.startsWith('video/') || normalizedMime.startsWith('audio/');
  if (!isMedia && value.fileSizeBytes > maximumDocumentSizeBytes) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['fileSizeBytes'],
      message: 'Documents and images must be 25 MB or smaller.',
    });
  }
});

export const listSharedFilesQuerySchema = z.object({
  meetingId: z.string().uuid(),
});

export const sharedFileIdParamsSchema = z.object({
  id: z.string().uuid(),
});
