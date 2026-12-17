import 'dotenv/config';
import { AbortController } from 'abort-controller';
import { Bot, InlineKeyboard } from 'grammy';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import { auditLogs } from '../db/schema/audit.schema.js';
import { meetings } from '../db/schema/meetings.schema.js';
import { type ActionItem } from '../db/schema/intelligence.schema.js';
import { telegramGroups, users } from '../db/schema/users.schema.js';
import {
  recordTelegramMembershipDeparture,
  recordTelegramMembershipEvent,
  verifyAndUpdateGroupMembership,
} from './group-membership-verification.service.js';
import { createTelegramGroupJoinToken } from './meeting-join-token.service.js';
import { createTelegramMeetingLoginCode } from './telegram-meeting-login-code.service.js';

type TelegramMemberUser = {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
};

export const TELEGRAM_ALLOWED_UPDATES = [
  'message',
  'callback_query',
  'chat_member',
  'my_chat_member',
] as const;

export function buildTelegramWebhookEndpoint(baseOrFullUrl: string): string {
  const trimmed = baseOrFullUrl.trim().replace(/\/+$/, '');
  return trimmed.endsWith('/api/webhooks/telegram')
    ? trimmed
    : `${trimmed}/api/webhooks/telegram`;
}

const token = process.env.TELEGRAM_BOT_TOKEN;

if (!token) {
  throw new Error('TELEGRAM_BOT_TOKEN must be set before initializing the Telegram bot.');
}

export const bot = new Bot(token);

function getFrontendBaseUrl(): string {
  return (process.env.FRONTEND_URL || 'http://localhost:5173')
    .trim()
    .replace(/\/$/, '');
}

const botInitializationTimeoutMs = 10_000;
let botInitialization:
  | { controller: AbortController; promise: Promise<void> }
  | undefined;
let telegramInitializationStopped = false;

export async function initializeTelegramBot(): Promise<void> {
  if (bot.isInited()) {
    return;
  }
  if (telegramInitializationStopped) {
    throw new Error('Telegram bot initialization was stopped during server shutdown.');
  }

  if (!botInitialization) {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, botInitializationTimeoutMs);
    const attempt: { controller: AbortController; promise: Promise<void> } = {
      controller,
      promise: Promise.resolve(),
    };
    attempt.promise = bot.init(controller.signal)
      .catch((error: unknown) => {
        if (timedOut) {
          throw new Error('Timed out initializing the Telegram bot.', { cause: error });
        }
        throw error;
      })
      .finally(() => {
        clearTimeout(timeout);
        if (botInitialization === attempt) {
          botInitialization = undefined;
        }
      });
    botInitialization = attempt;
  }

  await botInitialization.promise;
}

export function stopTelegramBotInitialization(): void {
  telegramInitializationStopped = true;
  botInitialization?.controller.abort();
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function logJoinButtonUrl(joinUrl: string): void {
  const safeUrl = joinUrl.replace(/([?&#](?:loginCode|autoToken|t)=)[^&#]*/g, '$1[redacted]');
  console.log('[Telegram] Join button URL:', safeUrl);
}

export function getMeetingJoinUrl(meetingId: string, groupJoinToken?: string): string {
  const joinUrl = `${getFrontendBaseUrl()}/meetings/${encodeURIComponent(meetingId)}/join`;
  return groupJoinToken
    ? `${joinUrl}?t=${encodeURIComponent(groupJoinToken)}`
    : joinUrl;
}

function getMeetingJoinKeyboard(joinUrl: string): InlineKeyboard {
  logJoinButtonUrl(joinUrl);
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
    'The meeting room opens at the scheduled start time.',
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

export async function postMeetingSummaryToGroup(
  telegramChatId: string,
  meetingTitle: string,
  summaryMd: string,
  actionItems: Array<Pick<ActionItem, 'title' | 'dueAt'>>,
): Promise<void> {
  const summaryCharacters = Array.from(summaryMd.trim() || 'No executive summary was generated.');
  const summaryParts: string[] = [];
  for (let index = 0; index < summaryCharacters.length; index += 600) {
    summaryParts.push(summaryCharacters.slice(index, index + 600).join(''));
  }
  const messageParts = [
    `<b>Meeting summary: ${escapeHtml(meetingTitle)}</b>`,
    ...summaryParts.map((part, index) =>
      `${index === 0 ? '<b>Executive summary</b>' : '<b>Summary continued</b>'}\n${escapeHtml(part)}`,
    ),
    ...(actionItems.length > 0
      ? [
          '<b>Action items</b>',
          ...actionItems.map((item) =>
            `• ${escapeHtml(item.title)}${item.dueAt ? ` (due ${item.dueAt.toISOString().slice(0, 10)})` : ''}`,
          ),
        ]
      : []),
  ];
  const messages: string[] = [];
  let currentMessage = '';
  for (const part of messageParts) {
    if (currentMessage && currentMessage.length + part.length + 2 > 3_900) {
      messages.push(currentMessage);
      currentMessage = '<b>Meeting summary continued</b>\n';
    }
    currentMessage = currentMessage ? `${currentMessage}\n\n${part}` : part;
  }
  if (currentMessage) {
    messages.push(currentMessage);
  }

  try {
    for (const message of messages) {
      await bot.api.sendMessage(telegramChatId, message, { parse_mode: 'HTML' });
    }
  } catch (error) {
    console.error(`Failed to post AI summary for meeting "${meetingTitle}" to Telegram:`, error);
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
  const message = [
    escapeHtml(params.message),
    ...(params.includeJoinButton ? [getJoinLinkText(joinUrl)] : []),
  ].join('\n');

  await bot.api.sendMessage(params.telegramChatId, message, {
    parse_mode: 'HTML',
    ...(params.includeJoinButton
      ? { reply_markup: getMeetingJoinKeyboard(joinUrl) }
      : {}),
  });
}

export async function sendMeetingStartedNotificationToGroup(params: {
  telegramChatId: string;
  meetingId: string;
  title: string;
}): Promise<void> {
  await bot.api.sendMessage(
    params.telegramChatId,
    `🚀 "${escapeHtml(params.title)}" has started! Click below to join:`,
    {
      parse_mode: 'HTML',
      reply_markup: new InlineKeyboard().text(
        '🎥 Join Meeting Room',
        `join_meeting:${params.meetingId}`,
      ),
    },
  );
}

bot.callbackQuery(/^join_link:([0-9a-f-]{36})$/i, async (ctx) => {
  const joinUrl = getMeetingJoinUrl(ctx.match[1]);
  await ctx.answerCallbackQuery({ text: 'Join link sent to the group.' });
  await ctx.reply(getJoinLinkText(joinUrl), { parse_mode: 'HTML' });
});

bot.callbackQuery(/^join_meeting:([0-9a-f-]+)$/i, async (ctx) => {
  const sender = ctx.from;
  const parsedMeetingId = z.string().uuid().safeParse(ctx.match[1]);
  if (!parsedMeetingId.success) {
    await ctx.answerCallbackQuery({
      text: 'This meeting link is invalid.',
      show_alert: true,
    });
    return;
  }

  const [meeting] = await db
    .select({
      id: meetings.id,
      groupId: meetings.groupId,
      title: meetings.title,
      status: meetings.status,
      scheduledAt: meetings.scheduledAt,
      expiresAt: meetings.expiresAt,
      telegramChatId: telegramGroups.telegramGroupId,
      isSuspended: telegramGroups.isSuspended,
    })
    .from(meetings)
    .innerJoin(telegramGroups, eq(meetings.groupId, telegramGroups.id))
    .where(eq(meetings.id, parsedMeetingId.data))
    .limit(1);

  if (!meeting || meeting.isSuspended) {
    await ctx.answerCallbackQuery({
      text: 'This meeting is not available.',
      show_alert: true,
    });
    return;
  }
  if (Date.now() < new Date(meeting.scheduledAt).getTime()) {
    await ctx.answerCallbackQuery({
      text: '⏳ Meeting has not started yet.',
      show_alert: true,
    });
    return;
  }
  if (
    meeting.status === 'ENDED' ||
    meeting.status === 'ENDING' ||
    meeting.status === 'CANCELLED'
  ) {
    await ctx.answerCallbackQuery({
      text: '🛑 This meeting has already ended.',
      show_alert: true,
    });
    return;
  }
  if (meeting.expiresAt && Date.now() >= new Date(meeting.expiresAt).getTime()) {
    await ctx.answerCallbackQuery({
      text: 'This meeting has passed its close time. Request a new meeting link.',
      show_alert: true,
    });
    return;
  }

  let isGroupMember: boolean;
  try {
    isGroupMember = await verifyGroupMembership(meeting.telegramChatId, String(sender.id));
  } catch (error) {
    console.error(`Telegram membership verification failed for user ${sender.id}:`, error);
    await ctx.answerCallbackQuery({
      text: 'Could not verify your group membership. Please try again.',
      show_alert: true,
    });
    return;
  }
  if (!isGroupMember) {
    await ctx.answerCallbackQuery({
      text: '⛔ Access denied: You are not a member of this group.',
      show_alert: true,
    });
    return;
  }

  const displayName = [sender.first_name, sender.last_name].filter(Boolean).join(' ');
  const [user] = await db
    .insert(users)
    .values({
      displayName,
      telegramUserId: String(sender.id),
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
    await ctx.answerCallbackQuery({ text: 'This account is banned.', show_alert: true });
    return;
  }

  try {
    await recordTelegramMembershipEvent(meeting.groupId, user.id);
  } catch (error) {
    console.error(`Could not record group membership for user ${user.id}:`, error);
    await ctx.answerCallbackQuery({
      text: 'Could not prepare your meeting access. Please try again.',
      show_alert: true,
    });
    return;
  }

  const loginCode = await createTelegramMeetingLoginCode(user.id, meeting.id);
  const personalJoinUrl =
    `${getFrontendBaseUrl()}/meetings/${encodeURIComponent(meeting.id)}/join` +
    `#loginCode=${encodeURIComponent(loginCode)}`;
  logJoinButtonUrl(personalJoinUrl);

  let privateLinkSent = false;
  try {
    const buttonLabel = `🎥 Enter Room (${sender.first_name})`.slice(0, 64);
    const isHttps = personalJoinUrl.startsWith('https://');
    await ctx.api.sendMessage(
      sender.id,
      [
        'You are verified. Use this one-time private link to enter the meeting room:',
        `<a href="${escapeHtml(personalJoinUrl)}">${escapeHtml(buttonLabel)}</a>`,
      ].join('\n'),
      {
        parse_mode: 'HTML',
        ...(isHttps
          ? { reply_markup: new InlineKeyboard().url(buttonLabel, personalJoinUrl) }
          : {}),
      },
    );
    privateLinkSent = true;
  } catch (error) {
    console.error(`Could not send private meeting link to Telegram user ${sender.id}:`, error);
  }

  try {
    await ctx.answerCallbackQuery({
      text: privateLinkSent
        ? '✅ Verified! I sent the link in your private chat.'
        : '✅ Verified! Open a private chat with the bot, then press Join Meeting Room again.',
      show_alert: false,
    });
  } catch (error) {
    console.error(`Could not answer join callback for Telegram user ${sender.id}:`, error);
  }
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

  await recordTelegramMembershipEvent(groupId, user.id);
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
      await recordTelegramMembershipDeparture(group.id, user.id);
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
    await verifyAndUpdateGroupMembership(group.id, userId, async () => {
      try {
        const member = await bot.api.getChatMember(
          Number(group.telegramGroupId),
          Number(telegramUserId),
        );
        if (
          member.status === 'creator' ||
          member.status === 'administrator' ||
          member.status === 'member' ||
          (member.status === 'restricted' && member.is_member)
        ) {
          return true;
        }
        if (
          member.status === 'left' ||
          member.status === 'kicked' ||
          (member.status === 'restricted' && !member.is_member)
        ) {
          return false;
        }
        return undefined;
      } catch {
        return undefined;
      }
    });
  }
}

bot.command('start', async (ctx) => {
  const payload = ctx.match.trim();
  if (payload.startsWith('join_')) {
    if (ctx.chat.type !== 'private') {
      await ctx.reply('Open this bot in a private chat to continue signing in.');
      return;
    }

    const meetingId = payload.replace('join_', '').trim();
    const parsedMeetingId = z.string().uuid().safeParse(meetingId);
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
        expiresAt: meetings.expiresAt,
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
      meeting.status === 'ENDING' ||
      meeting.status === 'CANCELLED'
    ) {
      await ctx.reply('🛑 This meeting has ended');
      return;
    }
    if (meeting.expiresAt && Date.now() >= new Date(meeting.expiresAt).getTime()) {
      await ctx.reply('This meeting has passed its close time. Request a new meeting link.');
      return;
    }
    if (Date.now() < new Date(meeting.scheduledAt).getTime()) {
      await ctx.reply('⏳ This meeting has not started yet');
      return;
    }

    const sender = ctx.from;
    if (!sender || sender.is_bot) {
      await ctx.reply('I could not identify your Telegram account.');
      return;
    }

    const telegramUserId = String(sender.id);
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

    let membershipVerification: Awaited<ReturnType<typeof verifyAndUpdateGroupMembership>>;
    try {
      membershipVerification = await verifyAndUpdateGroupMembership(
        meeting.groupId,
        user.id,
        () => verifyGroupMembership(meeting.telegramChatId, telegramUserId),
      );
    } catch (error) {
      console.error(`Telegram membership verification failed for user ${telegramUserId}:`, error);
      await ctx.reply('I could not verify your group membership. Please try again later.');
      return;
    }

    if (membershipVerification.status === 'not_member') {
      await ctx.reply('⛔ Access denied: You are not a member of this Telegram group');
      return;
    }
    if (membershipVerification.status !== 'member') {
      await ctx.reply('Your group membership changed. Please open the meeting link again.');
      return;
    }

    const loginCode = await createTelegramMeetingLoginCode(user.id, meeting.id);
    const joinUrl =
      `${getFrontendBaseUrl()}/meetings/${encodeURIComponent(meeting.id)}/join` +
      `#loginCode=${encodeURIComponent(loginCode)}`;
    logJoinButtonUrl(joinUrl);
    const isHttps = joinUrl.startsWith('https://');
    await ctx.reply(
      [
        `You are verified for "${escapeHtml(meeting.title)}".`,
        `<a href="${escapeHtml(joinUrl)}">🎥 Enter Meeting Room Now</a>`,
      ].join('\n'),
      {
        parse_mode: 'HTML',
        ...(isHttps
          ? { reply_markup: new InlineKeyboard().url('🎥 Enter Meeting Room Now', joinUrl) }
          : {}),
      },
    );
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

  await recordTelegramMembershipEvent(group.id, user.id, 'OWNER');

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

  if (member.status === 'left' || member.status === 'kicked') {
    return false;
  }
  if (member.status === 'restricted') {
    return member.is_member;
  }

  return (
    member.status === 'creator' ||
    member.status === 'administrator' ||
    member.status === 'member'
  );
}
