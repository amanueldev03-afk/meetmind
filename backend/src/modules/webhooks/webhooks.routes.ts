import express, { Router } from 'express';
import { handleLiveKitWebhook } from './livekit.webhook.js';
import { handleTelegramWebhook } from './telegram.webhook.js';

const router = Router();

router.post(
  '/livekit',
  express.raw({ type: 'application/webhook+json' }),
  handleLiveKitWebhook,
);
router.post('/telegram', express.json(), handleTelegramWebhook);

export default router;
