import type { Request, Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { auditLogs } from '../../db/schema/audit.schema.js';
import { meetings, sharedFiles } from '../../db/schema/meetings.schema.js';
import { groupMemberships, users } from '../../db/schema/users.schema.js';
import {
  deleteCloudinaryAsset,
  generateSignedUploadParams,
  CloudinaryConfigurationError,
  getCloudinaryResourceType,
  getCloudinaryConfig,
} from '../../services/cloudinary.service.js';
import {
  listSharedFilesQuerySchema,
  sharedFileIdParamsSchema,
  sharedFileSchema,
  signUploadSchema,
} from './files.schema.js';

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

function isCloudinaryUrl(fileUrl: string, cloudName: string, publicId: string): boolean {
  try {
    const url = new URL(fileUrl);
    const path = decodeURIComponent(url.pathname);
    return (
      url.protocol === 'https:' &&
      url.hostname === 'res.cloudinary.com' &&
      path.startsWith(`/${cloudName}/`) &&
      path.includes('/upload/') &&
      path.includes(`/${publicId}`)
    );
  } catch {
    return false;
  }
}

export async function signFileUpload(req: Request, res: Response): Promise<void> {
  const parsed = signUploadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid meeting ID.', details: parsed.error.issues });
    return;
  }

  const meeting = await getAccessibleMeeting(parsed.data.meetingId, req.user!.id);
  if (!meeting) {
    res.status(403).json({ error: 'You do not have access to this meeting.' });
    return;
  }

  const folder = `meetmind/meetings/${meeting.id}`;
  try {
    res.json(generateSignedUploadParams(folder));
  } catch (error) {
    if (error instanceof CloudinaryConfigurationError) {
      res.status(503).json({ error: error.message });
      return;
    }
    throw error;
  }
}

export async function saveSharedFile(req: Request, res: Response): Promise<void> {
  const parsed = sharedFileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid shared file details.', details: parsed.error.issues });
    return;
  }

  const meeting = await getAccessibleMeeting(parsed.data.meetingId, req.user!.id);
  if (!meeting) {
    res.status(403).json({ error: 'You do not have access to this meeting.' });
    return;
  }

  const config = getCloudinaryConfig();
  if (!config) {
    res.status(503).json({ error: 'Cloudinary is not configured.' });
    return;
  }
  const expectedFolder = `meetmind/meetings/${meeting.id}/`;
  if (
    !parsed.data.cloudinaryPublicId.startsWith(expectedFolder) ||
    !isCloudinaryUrl(
      parsed.data.fileUrl,
      config.cloudName,
      parsed.data.cloudinaryPublicId,
    )
  ) {
    res.status(400).json({
      error: "The file must be uploaded to this meeting's Cloudinary folder.",
    });
    return;
  }

  const [file] = await db
    .insert(sharedFiles)
    .values({
      meetingId: meeting.id,
      uploadedById: req.user!.id,
      fileName: parsed.data.fileName,
      fileUrl: parsed.data.fileUrl,
      cloudinaryPublicId: parsed.data.cloudinaryPublicId,
      contentType: parsed.data.mimeType,
      sizeBytes: parsed.data.fileSizeBytes,
    })
    .returning();

  await db.insert(auditLogs).values({
    groupId: meeting.groupId,
    actorId: req.user!.id,
    action: 'FILE_SHARED',
    metadata: {
      meetingId: meeting.id,
      fileId: file.id,
      fileName: file.fileName,
      cloudinaryPublicId: file.cloudinaryPublicId,
      fileSizeBytes: file.sizeBytes,
    },
  });

  res.status(201).json({ file });
}

export async function listSharedFiles(req: Request, res: Response): Promise<void> {
  const parsed = listSharedFilesQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'A valid meetingId query parameter is required.' });
    return;
  }

  const meeting = await getAccessibleMeeting(parsed.data.meetingId, req.user!.id);
  if (!meeting) {
    res.status(403).json({ error: 'You do not have access to this meeting.' });
    return;
  }

  const files = await db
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
    .orderBy(desc(sharedFiles.createdAt));

  res.json({ files });
}

export async function deleteSharedFile(req: Request, res: Response): Promise<void> {
  const parsed = sharedFileIdParamsSchema.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid file ID.', details: parsed.error.issues });
    return;
  }

  const [file] = await db
    .select({
      id: sharedFiles.id,
      meetingId: sharedFiles.meetingId,
      groupId: meetings.groupId,
      uploadedById: sharedFiles.uploadedById,
      fileName: sharedFiles.fileName,
      cloudinaryPublicId: sharedFiles.cloudinaryPublicId,
      contentType: sharedFiles.contentType,
      role: groupMemberships.role,
    })
    .from(sharedFiles)
    .innerJoin(meetings, eq(sharedFiles.meetingId, meetings.id))
    .leftJoin(
      groupMemberships,
      and(
        eq(groupMemberships.groupId, meetings.groupId),
        eq(groupMemberships.userId, req.user!.id),
      ),
    )
    .where(eq(sharedFiles.id, parsed.data.id))
    .limit(1);

  if (!file) {
    res.status(404).json({ error: 'Shared file not found.' });
    return;
  }
  if (!file.role) {
    res.status(403).json({ error: 'You do not have access to this meeting.' });
    return;
  }
  if (
    file.uploadedById !== req.user!.id &&
    file.role !== 'OWNER' &&
    file.role !== 'MANAGER'
  ) {
    res.status(403).json({ error: 'Only the uploader or a group manager can delete this file.' });
    return;
  }

  if (file.cloudinaryPublicId) {
    if (!getCloudinaryConfig()) {
      res.status(503).json({ error: 'Cloudinary is not configured.' });
      return;
    }
    await deleteCloudinaryAsset(
      file.cloudinaryPublicId,
      getCloudinaryResourceType(file.contentType),
    );
  }

  await db.delete(sharedFiles).where(eq(sharedFiles.id, file.id));
  await db.insert(auditLogs).values({
    groupId: file.groupId,
    actorId: req.user!.id,
    action: 'FILE_DELETED',
    metadata: {
      meetingId: file.meetingId,
      fileId: file.id,
      fileName: file.fileName,
      cloudinaryPublicId: file.cloudinaryPublicId,
    },
  });

  res.status(200).json({ deleted: true });
}
