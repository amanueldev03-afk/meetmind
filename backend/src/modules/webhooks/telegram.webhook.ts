import { timingSafeEqual } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { webhookCallback } from 'grammy';
import { bot } from '../../services/telegram.service.js';

function createExpressWebhookHandler() {
  return webhookCallback(bot, 'express');
}

let cachedWebhookHandler: ReturnType<typeof createExpressWebhookHandler> | undefined;

function getTelegramWebhookHandler() {
  if (!cachedWebhookHandler) {
    cachedWebhookHandler = createExpressWebhookHandler();
  }
  return cachedWebhookHandler;
}

function secretsMatch(expected: string, received: string): boolean {
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const receivedBuffer = Buffer.from(received, 'utf8');
  return (
    expectedBuffer.length === receivedBuffer.length &&
    timingSafeEqual(expectedBuffer, receivedBuffer)
  );
}

export async function handleTelegramWebhook(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!expectedSecret) {
    res.status(503).json({ error: 'Telegram webhook secret is not configured.' });
    return;
  }

  const receivedSecret = req.header('X-Telegram-Bot-Api-Secret-Token') ?? '';
  if (!receivedSecret || !secretsMatch(expectedSecret, receivedSecret)) {
    res.status(401).json({ error: 'Invalid Telegram webhook secret.' });
    return;
  }

  try {
    await getTelegramWebhookHandler()(req, res);
  } catch (error) {
    next(error);
  }
}
