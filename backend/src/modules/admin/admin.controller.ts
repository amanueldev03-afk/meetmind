import type { Request, Response } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { auditLogs } from '../../db/schema/audit.schema.js';
import { meetings } from '../../db/schema/meetings.schema.js';
import { groupMemberships, telegramGroups, users } from '../../db/schema/users.schema.js';
import {
  adminBanUserSchema,
  adminGroupParamsSchema,
  adminUpdateGroupSchema,
  adminUserParamsSchema,
} from './admin.schema.js';

export async function getAdminOverview(_req: Request, res: Response): Promise<void> {
  const [userCountRow, groupStatsRow, meetingCountRow] = await Promise.all([
    db.select({ count: sql<number>`COUNT(*)::int` }).from(users),
    db
      .select({
        count: sql<number>`COUNT(*)::int`,
        totalAiMinutesUsed: sql<number>`COALESCE(SUM(${telegramGroups.usedAiMinutes}), 0)::int`,
      })
      .from(telegramGroups),
    db.select({ count: sql<number>`COUNT(*)::int` }).from(meetings),
  ]);

  res.json({
    totalUsers: userCountRow[0]?.count ?? 0,
    totalGroups: groupStatsRow[0]?.count ?? 0,
    totalMeetings: meetingCountRow[0]?.count ?? 0,
    totalAiMinutesUsed: groupStatsRow[0]?.totalAiMinutesUsed ?? 0,
  });
}

export async function listAdminGroups(_req: Request, res: Response): Promise<void> {
  const result = await db.execute<{
    id: string;
    telegramGroupId: string;
    title: string;
    retentionDays: number;
    monthlyAiQuotaMinutes: number;
    usedAiMinutes: number;
    isSuspended: boolean;
    createdAt: string;
    memberCount: number;
    ownerId: string | null;
    ownerDisplayName: string | null;
    ownerTelegramUsername: string | null;
  }>(sql`
    SELECT
      g.id,
      g.telegram_group_id AS "telegramGroupId",
      g.title,
      g.retention_days AS "retentionDays",
      g.monthly_ai_quota_minutes AS "monthlyAiQuotaMinutes",
      g.used_ai_minutes AS "usedAiMinutes",
      g.is_suspended AS "isSuspended",
      g.created_at AS "createdAt",
      COALESCE(mc.member_count, 0)::int AS "memberCount",
      owner_info.user_id AS "ownerId",
      owner_info.display_name AS "ownerDisplayName",
      owner_info.telegram_username AS "ownerTelegramUsername"
    FROM ${telegramGroups} g
    LEFT JOIN (
      SELECT group_id, COUNT(*)::int AS member_count
      FROM ${groupMemberships}
      GROUP BY group_id
    ) mc ON mc.group_id = g.id
    LEFT JOIN LATERAL (
      SELECT gm.user_id, u.display_name, u.telegram_username
      FROM ${groupMemberships} gm
      INNER JOIN ${users} u ON u.id = gm.user_id
      WHERE gm.group_id = g.id AND gm.role = 'OWNER'
      ORDER BY gm.joined_at ASC
      LIMIT 1
    ) owner_info ON true
    ORDER BY g.created_at DESC
  `);

  res.json({ groups: result.rows });
}

export async function updateAdminGroup(req: Request, res: Response): Promise<void> {
  const parsedParams = adminGroupParamsSchema.safeParse(req.params);
  const parsedBody = adminUpdateGroupSchema.safeParse(req.body);
  if (!parsedParams.success || !parsedBody.success) {
    res.status(400).json({
      error: 'Invalid group update request.',
      details: !parsedParams.success ? parsedParams.error.issues : parsedBody.error?.issues,
    });
    return;
  }

  const [updated] = await db
    .update(telegramGroups)
    .set({
      ...(parsedBody.data.isSuspended !== undefined
        ? { isSuspended: parsedBody.data.isSuspended }
        : {}),
      ...(parsedBody.data.monthlyAiQuotaMinutes !== undefined
        ? { monthlyAiQuotaMinutes: parsedBody.data.monthlyAiQuotaMinutes }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(telegramGroups.id, parsedParams.data.groupId))
    .returning();

  if (!updated) {
    res.status(404).json({ error: 'Group not found.' });
    return;
  }

  await db.insert(auditLogs).values({
    groupId: updated.id,
    actorId: req.user!.id,
    action: 'ADMIN_GROUP_UPDATED',
    metadata: {
      isSuspended: updated.isSuspended,
      monthlyAiQuotaMinutes: updated.monthlyAiQuotaMinutes,
    },
  });

  res.json({ group: updated });
}

export async function listAdminUsers(_req: Request, res: Response): Promise<void> {
  const userRows = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      telegramUserId: users.telegramUserId,
      telegramUsername: users.telegramUsername,
      isSystemAdmin: users.isSystemAdmin,
      isBanned: users.isBanned,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(desc(users.createdAt));

  res.json({ users: userRows });
}

export async function updateUserBan(req: Request, res: Response): Promise<void> {
  const parsedParams = adminUserParamsSchema.safeParse(req.params);
  const parsedBody = adminBanUserSchema.safeParse(req.body);
  if (!parsedParams.success || !parsedBody.success) {
    res.status(400).json({
      error: 'Invalid user ban request.',
      details: !parsedParams.success ? parsedParams.error.issues : parsedBody.error?.issues,
    });
    return;
  }

  if (parsedParams.data.userId === req.user!.id) {
    res.status(400).json({ error: 'You cannot ban or unban your own account.' });
    return;
  }

  const [updated] = await db
    .update(users)
    .set({
      isBanned: parsedBody.data.isBanned,
      updatedAt: new Date(),
    })
    .where(eq(users.id, parsedParams.data.userId))
    .returning({
      id: users.id,
      displayName: users.displayName,
      telegramUserId: users.telegramUserId,
      telegramUsername: users.telegramUsername,
      isSystemAdmin: users.isSystemAdmin,
      isBanned: users.isBanned,
      createdAt: users.createdAt,
    });

  if (!updated) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  await db.insert(auditLogs).values({
    actorId: req.user!.id,
    action: 'USER_BAN_UPDATED',
    metadata: {
      targetUserId: updated.id,
      isBanned: updated.isBanned,
    },
  });

  res.json({ user: updated });
}

