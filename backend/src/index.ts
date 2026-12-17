import 'dotenv/config';
import cors from 'cors';
import express from 'express';
import { webhookCallback } from 'grammy';
import healthRoutes from './health/health.routes.js';
import { globalErrorHandler } from './middleware/error.middleware.js';
import adminRoutes from './modules/admin/admin.routes.js';
import authRoutes from './modules/auth/auth.routes.js';
import groupRoutes from './modules/groups/groups.routes.js';
import meetingRoutes from './modules/meetings/meetings.routes.js';
import fileRoutes from './modules/files/files.routes.js';
import intelligenceRoutes from './modules/intelligence/intelligence.routes.js';
import liveKitWebhookRoutes from './modules/webhooks/webhooks.routes.js';
import {
  bot,
  initializeTelegramBot,
  stopTelegramBotInitialization,
} from './services/telegram.service.js';
import { startReminderScheduler, stopReminderScheduler } from './workers/reminder.worker.js';
import { startRetentionWorker, stopRetentionWorker } from './workers/retention.worker.js';

const app = express();
const port = Number(process.env.PORT ?? 3000);
const isProduction = process.env.NODE_ENV === 'production';
const telegramWebhookUrl = process.env.TELEGRAM_WEBHOOK_URL;
const telegramWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
const telegramAllowedUpdates = [
  'message',
  'chat_member',
  'my_chat_member',
  'callback_query',
] as const;
const initialTelegramRetryDelayMs = 5_000;
const maximumTelegramRetryDelayMs = 60_000;

if (!Number.isInteger(port) || port <= 0) {
  throw new Error('PORT must be a positive integer.');
}

if (isProduction) {
  if (!telegramWebhookUrl || !telegramWebhookSecret) {
    throw new Error(
      'TELEGRAM_WEBHOOK_URL and TELEGRAM_WEBHOOK_SECRET must be set in production.',
    );
  }
  if (
    !telegramWebhookSecret.match(/^[A-Za-z0-9_-]{1,256}$/) ||
    !telegramWebhookUrl.startsWith('https://')
  ) {
    throw new Error('Telegram webhook URL must use HTTPS and its secret must be valid.');
  }
}

app.use(cors());
app.use(
  '/api/webhooks/livekit',
  express.raw({ type: 'application/webhook+json' }),
  liveKitWebhookRoutes,
);
app.use(express.json());
if (isProduction && telegramWebhookSecret) {
  app.post(
    '/api/webhooks/telegram',
    webhookCallback(bot, 'express', { secretToken: telegramWebhookSecret }),
  );
}
app.use('/health', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api', intelligenceRoutes);
app.use('/api/meetings', meetingRoutes);
app.use('/api/files', fileRoutes);
app.use(globalErrorHandler);

startReminderScheduler();
startRetentionWorker();

const server = app.listen(port, () => {
  console.log(`MeetMind API listening on port ${port}.`);
});

let shuttingDown = false;

server.once('close', () => {
  shuttingDown = true;
  stopReminderScheduler();
  stopRetentionWorker();
  stopTelegramBotInitialization();
  void bot.stop().catch((error: unknown) => {
    console.error(
      'Failed to stop Telegram long polling:',
      error instanceof Error ? error.message : 'Unknown error',
    );
  });
});

async function startTelegramLongPolling(): Promise<void> {
  let retryDelayMs = initialTelegramRetryDelayMs;

  while (!shuttingDown) {
    try {
      await initializeTelegramBot();
      await bot.start({
        allowed_updates: [...telegramAllowedUpdates],
      });
      return;
    } catch (error) {
      if (shuttingDown) {
        return;
      }

      console.error(
        `Telegram bot long polling failed; retrying in ${retryDelayMs / 1000}s:`,
        error instanceof Error ? error.message : 'Unknown error',
      );
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          server.off('close', onServerClose);
          resolve();
        }, retryDelayMs);
        const onServerClose = () => {
          clearTimeout(timer);
          resolve();
        };
        server.once('close', onServerClose);
      });
      retryDelayMs = Math.min(retryDelayMs * 2, maximumTelegramRetryDelayMs);
    }
  }
}

if (isProduction && telegramWebhookUrl && telegramWebhookSecret) {
  void bot.api
    .setWebhook(telegramWebhookUrl, {
      secret_token: telegramWebhookSecret,
      allowed_updates: [...telegramAllowedUpdates],
    })
    .catch((error: unknown) => {
      console.error('Telegram webhook setup failed:', error);
      stopReminderScheduler();
      stopRetentionWorker();
      process.exitCode = 1;
      server.close();
    });
} else {
  void startTelegramLongPolling();
}