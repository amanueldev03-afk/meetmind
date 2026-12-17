import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import {
  devLogin,
  exchangeMeetingCode,
  getCurrentUser,
  telegramLogin,
} from './auth.controller.js';

const router = Router();

router.post('/telegram', telegramLogin);
router.post('/exchange-meeting-code', exchangeMeetingCode);
if (
  process.env.NODE_ENV !== 'production' ||
  process.env.ENABLE_IDENTIFIER_LOGIN === 'true'
) {
  router.post('/dev-login', devLogin);
}
router.get('/me', requireAuth, getCurrentUser);

export default router;