import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { auditLogs } from '../db/schema/audit.schema.js';
import { meetingArtifacts } from '../db/schema/intelligence.schema.js';
import { meetings, sharedFiles } from '../db/schema/meetings.schema.js';
import { telegramGroups } from '../db/schema/users.schema.js';
import {
  deleteCloudinaryAsset,
  getCloudinaryConfig,
  getCloudinaryResourceType,
} from '../services/cloudinary.service.js';

const RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000;

let retentionTimer: ReturnType<typeof setInterval> | undefined;
let purgeInProgress = false;

export async function runRetentionPurge(now = new Date()): Promise<void> {
  if (purgeInProgress) {
    return;
  }
  purgeInProgress = true;

  try {
    const groups = await db
      .select({
        id: telegramGroups.id,
        retentionDays: telegramGroups.retentionDays,
      })
      .from(telegramGroups);

    const cloudinaryConfigured = Boolean(getCloudinaryConfig());

    for (const group of groups) {
      if (!Number.isInteger(group.retentionDays) || group.retentionDays <= 0) {
        continue;
      }

      const cutoffDate = new Date(now.getTime() - group.retentionDays * 24 * 60 * 60 * 1000);

      const expiredFiles = await db
        .select({
          id: sharedFiles.id,
          cloudinaryPublicId: sharedFiles.cloudinaryPublicId,
          contentType: sharedFiles.contentType,
        })
        .from(sharedFiles)
        .innerJoin(meetings, eq(sharedFiles.meetingId, meetings.id))
        .where(
          and(
            eq(meetings.groupId, group.id),
            lt(sharedFiles.createdAt, cutoffDate),
          ),
        );

      const expiredArtifacts = await db
        .select({
          id: meetingArtifacts.id,
          audioCloudinaryPublicId: meetingArtifacts.audioCloudinaryPublicId,
        })
        .from(meetingArtifacts)
        .innerJoin(meetings, eq(meetingArtifacts.meetingId, meetings.id))
        .where(
          and(
            eq(meetings.groupId, group.id),
            sql`COALESCE(${meetingArtifacts.completedAt}, ${meetingArtifacts.createdAt}) < ${cutoffDate}`,
          ),
        );

      if (expiredFiles.length === 0 && expiredArtifacts.length === 0) {
        continue;
      }

      if (cloudinaryConfigured) {
        for (const file of expiredFiles) {
          if (!file.cloudinaryPublicId) {
            continue;
          }
          try {
            await deleteCloudinaryAsset(
              file.cloudinaryPublicId,
              getCloudinaryResourceType(file.contentType),
            );
          } catch (error) {
            console.error(
              `Retention failed to delete Cloudinary file ${file.cloudinaryPublicId} for group ${group.id}:`,
              error,
            );
          }
        }

        for (const artifact of expiredArtifacts) {
          if (!artifact.audioCloudinaryPublicId) {
            continue;
          }
          try {
            await deleteCloudinaryAsset(artifact.audioCloudinaryPublicId, 'video');
          } catch (error) {
            console.error(
              `Retention failed to delete Cloudinary artifact ${artifact.audioCloudinaryPublicId} for group ${group.id}:`,
              error,
            );
          }
        }
      }

      if (expiredFiles.length > 0) {
        await db
          .delete(sharedFiles)
          .where(inArray(sharedFiles.id, expiredFiles.map((file) => file.id)));
      }

      if (expiredArtifacts.length > 0) {
        await db
          .delete(meetingArtifacts)
          .where(
            inArray(
              meetingArtifacts.id,
              expiredArtifacts.map((artifact) => artifact.id),
            ),
          );
      }

      await db.insert(auditLogs).values({
        groupId: group.id,
        actorId: null,
        action: 'RETENTION_PURGE',
        metadata: {
          retentionDays: group.retentionDays,
          cutoffIso: cutoffDate.toISOString(),
          purgedFilesCount: expiredFiles.length,
          purgedArtifactsCount: expiredArtifacts.length,
        },
      });
    }
  } catch (error) {
    console.error('Data retention purge failed:', error);
  } finally {
    purgeInProgress = false;
  }
}

export function startRetentionWorker(): void {
  if (retentionTimer !== undefined) {
    return;
  }

  void runRetentionPurge().catch((error: unknown) => {
    console.error('Initial data retention purge failed:', error);
  });

  retentionTimer = setInterval(() => {
    void runRetentionPurge().catch((error: unknown) => {
      console.error('Scheduled data retention purge failed:', error);
    });
  }, RETENTION_INTERVAL_MS);
}

export function stopRetentionWorker(): void {
  if (retentionTimer !== undefined) {
    clearInterval(retentionTimer);
    retentionTimer = undefined;
  }
}

