import type { RequestHandler } from 'express';
import { getArcjetClient, isArcjetEnabled } from '../config/arcjet.js';

export const arcjetMiddleware: RequestHandler = async (req, res, next) => {
  if (!isArcjetEnabled()) {
    next();
    return;
  }

  const requestPath = req.originalUrl || req.url;
  if (
    requestPath.startsWith('/health') ||
    requestPath.startsWith('/api/webhooks') ||
    !requestPath.startsWith('/api')
  ) {
    next();
    return;
  }

  try {
    const client = await getArcjetClient();
    if (!client) {
      next();
      return;
    }

    const decision = await client.protect(req, { requested: 1 });
    if (decision.isDenied()) {
      if (decision.reason.isRateLimit()) {
        res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
        return;
      }
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
  } catch (error) {
    console.error('Arcjet protection check failed; allowing request:', error);
  }

  next();
};

