import type { RequestHandler } from 'express';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { meetings } from '../db/schema/meetings.schema.js';
import { groupMemberships, groupRoleEnum, telegramGroups } from '../db/schema/users.schema.js';
import { groupIdSchema } from '../modules/groups/groups.schema.js';
import { z } from 'zod';

type GroupRole = (typeof groupRoleEnum.enumValues)[number];

export const requireSystemAdmin: RequestHandler = (req, res, next) => {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication is required.' });
    return;
  }
  if (!req.user.isSystemAdmin) {
    res.status(403).json({ error: 'System administrator access is required.' });
    return;
  }
  next();
};

export function requireGroupRole(allowedRoles: readonly GroupRole[]): RequestHandler {
  return async (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication is required.' });
      return;
    }

    const groupIdCandidate =
      req.params.groupId ??
      (req.method === 'GET' ? req.query?.groupId : req.body?.groupId ?? req.query?.groupId);
    const parsedGroupId = groupIdSchema.safeParse(groupIdCandidate);
    if (!parsedGroupId.success) {
      res.status(400).json({ error: 'Invalid group ID.' });
      return;
    }

    const [membership] = await db
      .select({
        id: groupMemberships.id,
        groupId: groupMemberships.groupId,
        userId: groupMemberships.userId,
        role: groupMemberships.role,
        joinedAt: groupMemberships.joinedAt,
        lastVerifiedAt: groupMemberships.lastVerifiedAt,
        membershipVersion: groupMemberships.membershipVersion,
        isSuspended: telegramGroups.isSuspended,
      })
      .from(groupMemberships)
      .innerJoin(telegramGroups, eq(groupMemberships.groupId, telegramGroups.id))
      .where(
        and(
          eq(groupMemberships.groupId, parsedGroupId.data),
          eq(groupMemberships.userId, req.user.id),
        ),
      )
      .limit(1);

    if (!membership || membership.isSuspended || !allowedRoles.includes(membership.role)) {
      const isMeetingCreateRequest =
        req.method === 'POST' && req.baseUrl.endsWith('/meetings') && req.path === '/';
      if (isMeetingCreateRequest) {
        console.warn('Meeting creation authorization denied.', {
          userId: req.user?.id,
          bodyGroupId: req.body?.groupId,
          requestedGroupId: parsedGroupId.data,
          groupMembershipLookup: membership
            ? {
                groupId: membership.groupId,
                role: membership.role,
                isSuspended: membership.isSuspended,
              }
            : null,
        });
      }

      const error = !isMeetingCreateRequest
        ? 'You do not have the required group role.'
        : !membership
          ? 'You are not a member of the requested group.'
          : membership.isSuspended
            ? 'The requested group is suspended.'
            : 'Only group owners and managers can create meetings.';
      res.status(403).json({ error });
      return;
    }

    const { isSuspended: _isSuspended, ...groupMembership } = membership;
    req.groupMembership = groupMembership;
    next();
  };
}

export function requireMeetingRole(allowedRoles: readonly GroupRole[]): RequestHandler {
  return async (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication is required.' });
      return;
    }

    const parsedMeetingId = z.string().uuid().safeParse(req.params.id);
    if (!parsedMeetingId.success) {
      res.status(400).json({ error: 'Invalid meeting ID.' });
      return;
    }

    const [meeting] = await db
      .select()
      .from(meetings)
      .where(eq(meetings.id, parsedMeetingId.data))
      .limit(1);

    if (!meeting) {
      res.status(404).json({ error: 'Meeting not found.' });
      return;
    }

    const [membership] = await db
      .select({
        id: groupMemberships.id,
        groupId: groupMemberships.groupId,
        userId: groupMemberships.userId,
        role: groupMemberships.role,
        joinedAt: groupMemberships.joinedAt,
        lastVerifiedAt: groupMemberships.lastVerifiedAt,
        membershipVersion: groupMemberships.membershipVersion,
        isSuspended: telegramGroups.isSuspended,
      })
      .from(groupMemberships)
      .innerJoin(telegramGroups, eq(groupMemberships.groupId, telegramGroups.id))
      .where(
        and(
          eq(groupMemberships.groupId, meeting.groupId),
          eq(groupMemberships.userId, req.user.id),
        ),
      )
      .limit(1);

    if (!membership || membership.isSuspended || !allowedRoles.includes(membership.role)) {
      res.status(403).json({ error: 'You do not have the required group role.' });
      return;
    }

    const { isSuspended: _isSuspended, ...groupMembership } = membership;
    req.meeting = meeting;
    req.groupMembership = groupMembership;
    next();
  };
}