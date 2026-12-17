import cors from 'cors';
import express from 'express';
import { env } from './config/env.js';
import healthRoutes from './health/health.routes.js';
import { arcjetMiddleware } from './middleware/arcjet.middleware.js';
import { globalErrorHandler } from './middleware/error.middleware.js';
import adminRoutes from './modules/admin/admin.routes.js';
import authRoutes from './modules/auth/auth.routes.js';
import fileRoutes from './modules/files/files.routes.js';
import groupRoutes from './modules/groups/groups.routes.js';
import intelligenceRoutes from './modules/intelligence/intelligence.routes.js';
import meetingRoutes from './modules/meetings/meetings.routes.js';
import webhookRoutes from './modules/webhooks/webhooks.routes.js';
import {
  TELEGRAM_ALLOWED_UPDATES,
  bot,
  buildTelegramWebhookEndpoint,
  initializeTelegramBot,
  stopTelegramBotInitialization,
} from './services/telegram.service.js';
import { startReminderScheduler, stopReminderScheduler } from './workers/reminder.worker.js';
import { startRetentionWorker, stopRetentionWorker } from './workers/retention.worker.js';

const app = express();
const port = env.PORT;
const isProduction = env.NODE_ENV === 'production';
const telegramWebhookUrl = env.TELEGRAM_WEBHOOK_URL;
const telegramWebhookSecret = env.TELEGRAM_WEBHOOK_SECRET;
const initialTelegramRetryDelayMs = 5_000;
const maximumTelegramRetryDelayMs = 60_000;

app.use(cors());
app.use('/api/webhooks', webhookRoutes);
app.use(express.json());
app.use('/health', healthRoutes);
app.use(arcjetMiddleware);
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
        allowed_updates: [...TELEGRAM_ALLOWED_UPDATES],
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

if (isProduction && telegramWebhookUrl) {
  const webhookEndpoint = buildTelegramWebhookEndpoint(telegramWebhookUrl);
  void bot.api
    .setWebhook(webhookEndpoint, {
      secret_token: telegramWebhookSecret,
      allowed_updates: [...TELEGRAM_ALLOWED_UPDATES],
    })
    .then(() => {
      console.log(`Telegram webhook configured at ${webhookEndpoint}.`);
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
