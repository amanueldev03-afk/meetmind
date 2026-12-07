import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Request, Response } from 'express';
import { eq, ilike } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { meetings } from '../../db/schema/meetings.schema.js';
import { groupMemberships, telegramGroups, users } from '../../db/schema/users.schema.js';
import {
  syncUserGroupMemberships,
  verifyGroupMembership,
} from '../../services/telegram.service.js';
import { verifyAndUpdateGroupMembership } from '../../services/group-membership-verification.service.js';
import { consumeTelegramMeetingLoginCode } from '../../services/telegram-meeting-login-code.service.js';
import {
  devLoginSchema,
  exchangeMeetingCodeSchema,
  telegramLoginSchema,
} from './auth.schema.js';
import { getJwtSecret, signAuthToken } from './auth.utils.js';

function getProfile(user: typeof users.$inferSelect) {
  return {
    id: user.id,
    displayName: user.displayName,
    email: user.email,
    telegramUserId: user.telegramUserId,
    telegramUsername: user.telegramUsername,
    avatarUrl: user.avatarUrl,
    isSystemAdmin: user.isSystemAdmin,
    createdAt: user.createdAt,
  };
}

async function getMemberships(userId: string) {
  return db
    .select({
      groupId: groupMemberships.groupId,
      role: groupMemberships.role,
    })
    .from(groupMemberships)
    .where(eq(groupMemberships.userId, userId));
}

function verifyTelegramPayload(
  payload: Record<string, unknown> & { hash: string },
  botToken: string,
): boolean {
  const checkStringEntries = Object.entries(payload).filter(([key]) => key !== 'hash');
  if (
    checkStringEntries.some(
      ([, value]) =>
        typeof value !== 'string' &&
        typeof value !== 'number' &&
        typeof value !== 'boolean',
    )
  ) {
    return false;
  }

  const dataCheckString = checkStringEntries
    .sort(([leftKey], [rightKey]) =>
      leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0,
    )
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('\n');
  const secretKey = createHash('sha256').update(botToken).digest();
  const expectedHash = createHmac('sha256', secretKey).update(dataCheckString).digest();
  const receivedHash = Buffer.from(payload.hash, 'hex');

  return receivedHash.length === expectedHash.length && timingSafeEqual(receivedHash, expectedHash);
}

export async function telegramLogin(req: Request, res: Response): Promise<void> {
  const parsed = telegramLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Telegram login payload.' });
    return;
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    res.status(500).json({ error: 'Telegram authentication is not configured.' });
    return;
  }

  if (!verifyTelegramPayload(parsed.data, botToken)) {
    res.status(401).json({ error: 'Invalid Telegram login signature.' });
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  if (parsed.data.auth_date > now + 60 || now - parsed.data.auth_date > 86400) {
    res.status(401).json({ error: 'Telegram login payload has expired.' });
    return;
  }

  const displayName = [parsed.data.first_name, parsed.data.last_name].filter(Boolean).join(' ');
  const [user] = await db
    .insert(users)
    .values({
      telegramUserId: String(parsed.data.id),
      displayName,
      telegramUsername: parsed.data.username ?? null,
      avatarUrl: parsed.data.photo_url ?? null,
    })
    .onConflictDoUpdate({
      target: users.telegramUserId,
      set: {
        displayName,
        telegramUsername: parsed.data.username ?? null,
        avatarUrl: parsed.data.photo_url ?? null,
        updatedAt: new Date(),
      },
    })
    .returning();

  if (user.isBanned) {
    res.status(403).json({ error: 'This account is banned.' });
    return;
  }

  const jwtSecret = getJwtSecret();
  if (!jwtSecret) {
    res.status(500).json({ error: 'JWT authentication is not configured.' });
    return;
  }

  await syncUserGroupMemberships(user.id, user.telegramUserId!);

  res.json({
    token: signAuthToken(user.id, jwtSecret),
    user: getProfile(user),
    memberships: await getMemberships(user.id),
  });
}

export async function exchangeMeetingCode(req: Request, res: Response): Promise<void> {
  const parsed = exchangeMeetingCodeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid meeting sign-in code.' });
    return;
  }

  const jwtSecret = getJwtSecret();
  if (!jwtSecret) {
    res.status(500).json({ error: 'JWT authentication is not configured.' });
    return;
  }

  const loginContext = await consumeTelegramMeetingLoginCode(parsed.data.code);
  if (!loginContext) {
    res.status(401).json({ error: 'This meeting sign-in link has expired or was already used.' });
    return;
  }

  const [meeting] = await db
    .select({
      id: meetings.id,
      groupId: meetings.groupId,
      status: meetings.status,
      scheduledAt: meetings.scheduledAt,
      expiresAt: meetings.expiresAt,
      telegramChatId: telegramGroups.telegramGroupId,
      isSuspended: telegramGroups.isSuspended,
    })
    .from(meetings)
    .innerJoin(telegramGroups, eq(meetings.groupId, telegramGroups.id))
    .where(eq(meetings.id, loginContext.meetingId))
    .limit(1);
  if (
    !meeting ||
    meeting.isSuspended ||
    meeting.status === 'ENDED' ||
    meeting.status === 'ENDING' ||
    meeting.status === 'CANCELLED'
  ) {
    res.status(410).json({ error: 'This meeting sign-in link is no longer valid.' });
    return;
  }
  const now = new Date();
  if (meeting.expiresAt && now >= meeting.expiresAt) {
    res.status(410).json({ error: 'This meeting has passed its close time. Request a new meeting link.' });
    return;
  }
  if (now < new Date(meeting.scheduledAt.getTime() - 3 * 60_000)) {
    res.status(403).json({
      error: 'Meeting sign-in opens 3 minutes before start time. Request a new meeting link when it opens.',
    });
    return;
  }

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.id, loginContext.userId))
    .limit(1);
  if (!user) {
    res.status(401).json({ error: 'This meeting sign-in link is no longer valid.' });
    return;
  }
  if (user.isBanned) {
    res.status(403).json({ error: 'This account is banned.' });
    return;
  }

  const telegramUserId = user.telegramUserId;
  if (!telegramUserId) {
    res.status(403).json({ error: 'You must be a current member of the meeting group to sign in.' });
    return;
  }

  let membershipVerification: Awaited<ReturnType<typeof verifyAndUpdateGroupMembership>>;
  try {
    membershipVerification = await verifyAndUpdateGroupMembership(
      meeting.groupId,
      user.id,
      () => verifyGroupMembership(meeting.telegramChatId, telegramUserId),
    );
  } catch (error) {
    console.error(`Telegram membership verification failed for user ${user.id}:`, error);
    res.status(502).json({
      error: 'Could not verify Telegram group membership. Request a new meeting sign-in link from Telegram.',
    });
    return;
  }
  if (membershipVerification.status === 'not_member') {
    res.status(403).json({ error: 'You must be a current member of the meeting group to sign in.' });
    return;
  }
  if (membershipVerification.status !== 'member') {
    const changed = membershipVerification.status === 'changed';
    res.status(changed ? 409 : 502).json({
      error: changed
        ? 'Group membership changed during verification. Request a new meeting sign-in link from Telegram.'
        : 'Could not verify Telegram group membership. Request a new meeting sign-in link from Telegram.',
    });
    return;
  }

  res.json({
    token: signAuthToken(user.id, jwtSecret),
    user: getProfile(user),
    memberships: await getMemberships(user.id),
  });
}

export async function devLogin(req: Request, res: Response): Promise<void> {
  if (
    process.env.NODE_ENV !== 'development' ||
    process.env.ENABLE_DEV_LOGIN !== 'true'
  ) {
    res.status(404).json({ error: 'Developer login is only available in development.' });
    return;
  }
  const remoteAddress = req.ip?.replace(/^::ffff:/i, '');
  const isLoopback =
    remoteAddress === '::1' ||
    (remoteAddress !== undefined &&
      isIP(remoteAddress) === 4 &&
      remoteAddress.split('.')[0] === '127');
  let isLocalFrontend = false;
  const configuredFrontendUrl = process.env.FRONTEND_URL;
  if (configuredFrontendUrl) {
    try {
      const hostname = new URL(configuredFrontendUrl).hostname.replace(/^\[|\]$/g, '');
      isLocalFrontend =
        hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname === '::1' ||
        (isIP(hostname) === 4 && hostname.split('.')[0] === '127');
    } catch {
      isLocalFrontend = false;
    }
  }
  let isLocalOrigin = false;
  const origin = req.header('Origin');
  if (origin) {
    try {
      const hostname = new URL(origin).hostname.replace(/^\[|\]$/g, '');
      isLocalOrigin =
        hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname === '::1' ||
        (isIP(hostname) === 4 && hostname.split('.')[0] === '127');
    } catch {
      isLocalOrigin = false;
    }
  }
  if (!isLoopback || !isLocalOrigin || !isLocalFrontend) {
    res.status(403).json({ error: 'Developer login is only available from this machine.' });
    return;
  }

  const parsed = devLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a Telegram username or numeric ID.' });
    return;
  }

  const identifier =
    parsed.data.identifier ??
    (parsed.data.telegramId === undefined ? '' : String(parsed.data.telegramId));
  const clean = identifier.trim().replace(/^@/, '');
  if (!clean) {
    res.status(400).json({ error: 'Enter a Telegram username or numeric ID.' });
    return;
  }
  const canonicalIdentifier = /^\d+$/.test(clean) ? BigInt(clean).toString() : clean;

  const [user] = await db
    .select()
    .from(users)
    .where(
      /^\d+$/.test(canonicalIdentifier)
        ? eq(users.telegramUserId, canonicalIdentifier)
        : ilike(users.telegramUsername, canonicalIdentifier.replace(/[\\%_]/g, '\\$&')),
    )
    .limit(1);

  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (user.isBanned) {
    res.status(403).json({ error: 'This account is banned.' });
    return;
  }
  if (!user.telegramUserId) {
    res.status(404).json({ error: 'Telegram account was not found for this user.' });
    return;
  }

  const jwtSecret = getJwtSecret();
  if (!jwtSecret) {
    res.status(500).json({ error: 'JWT authentication is not configured.' });
    return;
  }

  await syncUserGroupMemberships(user.id, user.telegramUserId);

  res.json({
    token: signAuthToken(user.id, jwtSecret),
    user: getProfile(user),
    memberships: await getMemberships(user.id),
  });
}

export async function getCurrentUser(req: Request, res: Response): Promise<void> {
  const [user] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  res.json({
    user: getProfile(user),
    memberships: await getMemberships(user.id),
  });
}