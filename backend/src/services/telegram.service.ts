import 'dotenv/config';
import { Bot, InlineKeyboard } from 'grammy';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import { auditLogs } from '../db/schema/audit.schema.js';
import { meetings } from '../db/schema/meetings.schema.js';
import { groupMemberships, telegramGroups, users } from '../db/schema/users.schema.js';
import { getJwtSecret, signAuthToken } from '../modules/auth/auth.utils.js';
import { createTelegramGroupJoinToken } from './meeting-join-token.service.js';

type TelegramMemberUser = {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
};

const token = process.env.TELEGRAM_BOT_TOKEN;

if (!token) {
  throw new Error('TELEGRAM_BOT_TOKEN must be set before initializing the Telegram bot.');
}

export const bot = new Bot(token);

function getFrontendBaseUrl(): string {
  return (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function getMeetingJoinUrl(meetingId: string, groupJoinToken?: string): string {
  const joinUrl = `${getFrontendBaseUrl()}/meetings/${encodeURIComponent(meetingId)}/join`;
  return groupJoinToken
    ? `${joinUrl}?t=${encodeURIComponent(groupJoinToken)}`
    : joinUrl;
}

export async function getMeetingStartDeepLink(meetingId: string): Promise<string> {
  let username = process.env.TELEGRAM_BOT_USERNAME?.trim();
  if (!username) {
    if (!bot.isInited()) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          bot.init(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error('Timed out initializing the Telegram bot.')),
              10_000,
            );
          }),
        ]);
      } finally {
        if (timeout !== undefined) {
          clearTimeout(timeout);
        }
      }
    }
    username = bot.botInfo.username;
  }
  username = username.replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{5,32}$/.test(username)) {
    throw new Error('Set TELEGRAM_BOT_USERNAME or initialize the Telegram bot before sending start links.');
  }
  return `https://t.me/${username}?start=join_${encodeURIComponent(meetingId)}`;
}

function isLocalFrontendUrl(): boolean {
  return getFrontendBaseUrl().toLowerCase().includes('localhost');
}

function getMeetingJoinKeyboard(joinUrl: string): InlineKeyboard {
  return new InlineKeyboard().url('🎥 Join Meeting Room', joinUrl);
}

function getJoinLinkText(joinUrl: string): string {
  return `<a href="${escapeHtml(joinUrl)}">🎥 Join Meeting Room</a>`;
}

export async function announceMeetingToGroup(params: {
  telegramChatId: string;
  meetingId: string;
  title: string;
  agenda?: string | null;
  scheduledAt: Date;
  expiresAt: Date;
}): Promise<void> {
  const agendaText = params.agenda?.trim();
  const agendaPreview = agendaText
    ? `${agendaText.slice(0, 500)}${agendaText.length > 500 ? '...' : ''}`
    : 'No agenda provided.';
  const message = [
    `<b>Title: ${escapeHtml(params.title)}</b>`,
    `Agenda: ${escapeHtml(agendaPreview)}`,
    `Start Time: ${escapeHtml(params.scheduledAt.toUTCString())}`,
    `Close Time: ${escapeHtml(params.expiresAt.toUTCString())}`,
    'Join button will be sent when the meeting starts.',
  ].join('\n');

  try {
    await bot.api.sendMessage(params.telegramChatId, message, {
      parse_mode: 'HTML',
    });
  } catch (error) {
    console.error(`Failed to announce meeting ${params.meetingId} to Telegram:`, error);
  }
}

export async function announceMeetingEndedToGroup(
  telegramChatId: string,
  title: string,
): Promise<void> {
  try {
    await bot.api.sendMessage(
      telegramChatId,
      `🛑 Meeting Ended: "${escapeHtml(title)}" has been closed by the host.`,
      { parse_mode: 'HTML' },
    );
  } catch (error) {
    console.error(`Failed to announce that meeting "${title}" ended in Telegram:`, error);
  }
}

export async function sendMeetingReminderToGroup(params: {
  telegramChatId: string;
  groupId: string;
  meetingId: string;
  message: string;
  includeJoinButton: boolean;
  joinUrl?: string;
}): Promise<void> {
  const groupJoinToken = params.includeJoinButton && !params.joinUrl
    ? createTelegramGroupJoinToken(params.groupId, params.meetingId)
    : undefined;
  const joinUrl = params.joinUrl ?? getMeetingJoinUrl(params.meetingId, groupJoinToken);
  const useLocalLinkFallback =
    params.includeJoinButton && !params.joinUrl && isLocalFrontendUrl();
  const message = [
    escapeHtml(params.message),
    ...(useLocalLinkFallback ? [getJoinLinkText(joinUrl)] : []),
  ].join('\n');

  await bot.api.sendMessage(params.telegramChatId, message, {
    parse_mode: 'HTML',
    ...(params.includeJoinButton && !useLocalLinkFallback
      ? { reply_markup: getMeetingJoinKeyboard(joinUrl) }
      : {}),
  });
}

bot.callbackQuery(/^join_link:([0-9a-f-]{36})$/i, async (ctx) => {
  const joinUrl = getMeetingJoinUrl(ctx.match[1]);
  await ctx.answerCallbackQuery({ text: 'Join link sent to the group.' });
  await ctx.reply(getJoinLinkText(joinUrl), { parse_mode: 'HTML' });
});

async function findLinkedGroup(telegramGroupId: string): Promise<{ id: string } | undefined> {
  const [group] = await db
    .select({ id: telegramGroups.id })
    .from(telegramGroups)
    .where(eq(telegramGroups.telegramGroupId, telegramGroupId))
    .limit(1);

  return group;
}

async function upsertGroupMember(
  groupId: string,
  telegramUser: TelegramMemberUser,
): Promise<void> {
  if (telegramUser.is_bot) {
    return;
  }

  const displayName = [telegramUser.first_name, telegramUser.last_name].filter(Boolean).join(' ');
  const telegramUserId = String(telegramUser.id);
  const [user] = await db
    .insert(users)
    .values({
      displayName,
      telegramUserId,
      telegramUsername: telegramUser.username ?? null,
    })
    .onConflictDoUpdate({
      target: users.telegramUserId,
      set: {
        displayName,
        telegramUsername: telegramUser.username ?? null,
        updatedAt: new Date(),
      },
    })
    .returning({ id: users.id });

  await db
    .insert(groupMemberships)
    .values({ groupId, userId: user.id, role: 'MEMBER' })
    .onConflictDoUpdate({
      target: [groupMemberships.groupId, groupMemberships.userId],
      set: { lastVerifiedAt: new Date() },
    });
}

bot.on('chat_member', async (ctx) => {
  const group = await findLinkedGroup(String(ctx.chat.id));
  if (!group) {
    return;
  }

  const member = ctx.chatMember.new_chat_member;
  const telegramUserId = String(member.user.id);
  if (member.user.is_bot) {
    return;
  }

  if (
    member.status === 'creator' ||
    member.status === 'administrator' ||
    member.status === 'member' ||
    (member.status === 'restricted' && member.is_member)
  ) {
    await upsertGroupMember(group.id, member.user);
    await db.insert(auditLogs).values({
      groupId: group.id,
      action: 'MEMBER_JOINED',
      metadata: { telegramUserId },
    });
  } else if (member.status === 'left' || member.status === 'kicked') {
    const [user] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.telegramUserId, telegramUserId))
      .limit(1);

    if (user) {
      await db
        .delete(groupMemberships)
        .where(
          and(
            eq(groupMemberships.groupId, group.id),
            eq(groupMemberships.userId, user.id),
          ),
        );
    }

    await db.insert(auditLogs).values({
      groupId: group.id,
      actorId: user?.id,
      action: 'MEMBER_REMOVED',
      metadata: { telegramUserId },
    });
  }
});

bot.on('message:new_chat_members', async (ctx) => {
  const group = await findLinkedGroup(String(ctx.chat.id));
  if (!group) {
    return;
  }

  for (const telegramUser of ctx.message.new_chat_members) {
    await upsertGroupMember(group.id, telegramUser);
  }
});

export async function syncUserGroupMemberships(
  userId: string,
  telegramUserId: string,
): Promise<void> {
  const groups = await db
    .select({ id: telegramGroups.id, telegramGroupId: telegramGroups.telegramGroupId })
    .from(telegramGroups)
    .where(eq(telegramGroups.isSuspended, false));

  for (const group of groups) {
    let member;
    try {
      member = await bot.api.getChatMember(Number(group.telegramGroupId), Number(telegramUserId));
    } catch {
      continue;
    }

    if (
      member.status === 'creator' ||
      member.status === 'administrator' ||
      member.status === 'member' ||
      (member.status === 'restricted' && member.is_member)
    ) {
      await db
        .insert(groupMemberships)
        .values({ groupId: group.id, userId, role: 'MEMBER' })
        .onConflictDoUpdate({
          target: [groupMemberships.groupId, groupMemberships.userId],
          set: { lastVerifiedAt: new Date() },
        });
    } else if (member.status === 'left' || member.status === 'kicked') {
      await db
        .delete(groupMemberships)
        .where(
          and(
            eq(groupMemberships.groupId, group.id),
            eq(groupMemberships.userId, userId),
          ),
        );
    }
  }
}

bot.command('start', async (ctx) => {
  const payload = ctx.match.trim();
  if (payload.startsWith('join_')) {
    if (ctx.chat.type !== 'private') {
      await ctx.reply('Open this bot in a private chat to continue signing in.');
      return;
    }

    const parsedMeetingId = z.string().uuid().safeParse(payload.slice('join_'.length));
    if (!parsedMeetingId.success) {
      await ctx.reply('This meeting link is invalid.');
      return;
    }

    const [meeting] = await db
      .select({
        id: meetings.id,
        groupId: meetings.groupId,
        title: meetings.title,
        status: meetings.status,
        scheduledAt: meetings.scheduledAt,
        telegramChatId: telegramGroups.telegramGroupId,
        isSuspended: telegramGroups.isSuspended,
      })
      .from(meetings)
      .innerJoin(telegramGroups, eq(meetings.groupId, telegramGroups.id))
      .where(eq(meetings.id, parsedMeetingId.data))
      .limit(1);

    if (!meeting || meeting.isSuspended) {
      await ctx.reply('This meeting is not available.');
      return;
    }
    if (
      meeting.status === 'ENDED' ||
      meeting.status === 'CANCELLED' ||
      meeting.status === 'ENDING'
    ) {
      await ctx.reply('This meeting is no longer available.');
      return;
    }
    if (meeting.scheduledAt > new Date()) {
      await ctx.reply('This meeting has not started yet.');
      return;
    }

    const sender = ctx.from;
    if (!sender || sender.is_bot) {
      await ctx.reply('I could not identify your Telegram account.');
      return;
    }

    const telegramUserId = String(sender.id);
    try {
      if (!(await verifyGroupMembership(meeting.telegramChatId, telegramUserId))) {
        await ctx.reply('You must be a current member of the meeting group to join.');
        return;
      }
    } catch (error) {
      console.error(`Telegram membership verification failed for user ${telegramUserId}:`, error);
      await ctx.reply('I could not verify your group membership. Please try again later.');
      return;
    }

    const displayName = [sender.first_name, sender.last_name].filter(Boolean).join(' ');
    const [user] = await db
      .insert(users)
      .values({
        displayName,
        telegramUserId,
        telegramUsername: sender.username ?? null,
      })
      .onConflictDoUpdate({
        target: users.telegramUserId,
        set: {
          displayName,
          telegramUsername: sender.username ?? null,
          updatedAt: new Date(),
        },
      })
      .returning({ id: users.id, isBanned: users.isBanned });

    if (user.isBanned) {
      await ctx.reply('This account is banned.');
      return;
    }

    await db
      .insert(groupMemberships)
      .values({ groupId: meeting.groupId, userId: user.id, role: 'MEMBER' })
      .onConflictDoUpdate({
        target: [groupMemberships.groupId, groupMemberships.userId],
        set: { lastVerifiedAt: new Date() },
      });

    const jwtSecret = getJwtSecret();
    if (!jwtSecret) {
      console.error('JWT authentication is not configured for Telegram meeting sign-in.');
      await ctx.reply('Automatic sign-in is unavailable. Please contact the administrator.');
      return;
    }

    const autoToken = signAuthToken(user.id, jwtSecret, '2h');
    const joinUrl = `${getFrontendBaseUrl()}/meetings/${encodeURIComponent(meeting.id)}/join?autoToken=${encodeURIComponent(autoToken)}`;
    if (isLocalFrontendUrl()) {
      await ctx.reply(
        `<a href="${escapeHtml(joinUrl)}">🎥 Enter Meeting Room Now</a>`,
        { parse_mode: 'HTML' },
      );
    } else {
      await ctx.reply(`You are verified for "${escapeHtml(meeting.title)}". Tap below to enter.`, {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard().url('🎥 Enter Meeting Room Now', joinUrl),
      });
    }
    return;
  }

  await ctx.reply(
    'Welcome to MeetMind! Add me to your Telegram group, then send /link there to connect the group.',
  );
});

bot.command('link', async (ctx) => {
  if (!ctx.chat || (ctx.chat.type !== 'group' && ctx.chat.type !== 'supergroup')) {
    await ctx.reply('Please run /link in the group you want to connect to MeetMind.');
    return;
  }

  const sender = ctx.from;
  if (!sender) {
    await ctx.reply('I could not identify your Telegram account. Please try again.');
    return;
  }

  const administrators = await ctx.getChatAdministrators();
  const isAdministrator = administrators.some(
    (member) =>
      member.user.id === sender.id &&
      (member.status === 'administrator' || member.status === 'creator'),
  );

  if (!isAdministrator) {
    await ctx.reply('Only a group administrator can connect this group to MeetMind.');
    return;
  }

  const [user] = await db
    .insert(users)
    .values({
      displayName: [sender.first_name, sender.last_name].filter(Boolean).join(' '),
      telegramUserId: String(sender.id),
      telegramUsername: sender.username ?? null,
    })
    .onConflictDoUpdate({
      target: users.telegramUserId,
      set: {
        displayName: [sender.first_name, sender.last_name].filter(Boolean).join(' '),
        telegramUsername: sender.username ?? null,
        updatedAt: new Date(),
      },
    })
    .returning({ id: users.id });

  const [group] = await db
    .insert(telegramGroups)
    .values({
      telegramGroupId: String(ctx.chat.id),
      title: ctx.chat.title,
      retentionDays: 30,
    })
    .onConflictDoUpdate({
      target: telegramGroups.telegramGroupId,
      set: {
        title: ctx.chat.title,
        updatedAt: new Date(),
      },
    })
    .returning({ id: telegramGroups.id });

  await db
    .insert(groupMemberships)
    .values({ groupId: group.id, userId: user.id, role: 'OWNER' })
    .onConflictDoUpdate({
      target: [groupMemberships.groupId, groupMemberships.userId],
      set: { role: 'OWNER' },
    });

  await db.insert(auditLogs).values({
    groupId: group.id,
    actorId: user.id,
    action: 'GROUP_LINKED',
  });

  await ctx.reply('This group is now connected to MeetMind.');
});

export async function verifyGroupMembership(
  telegramChatId: string,
  telegramUserId: string,
): Promise<boolean> {
  const chatId = Number(telegramChatId);
  const userId = Number(telegramUserId);

  if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(userId)) {
    throw new Error('Telegram chat and user IDs must be safe integers.');
  }

  const member = await bot.api.getChatMember(chatId, userId);

  return (
    member.status === 'creator' ||
    member.status === 'administrator' ||
    member.status === 'member' ||
    (member.status === 'restricted' && member.is_member)
  );
}