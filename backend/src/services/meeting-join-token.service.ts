import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { getJwtSecret } from '../modules/auth/auth.utils.js';

const meetingJoinTokenClaimsSchema = z.object({
  groupId: z.string().uuid(),
  meetingId: z.string().uuid(),
  purpose: z.literal('telegram_group_join'),
});

export function createTelegramGroupJoinToken(groupId: string, meetingId: string): string {
  const secret = getJwtSecret();
  if (!secret) {
    throw new Error('JWT authentication is not configured.');
  }

  return jwt.sign(
    { groupId, meetingId, purpose: 'telegram_group_join' },
    secret,
    { algorithm: 'HS256', expiresIn: '2h' },
  );
}

export function verifyTelegramGroupJoinToken(
  token: string,
  secret: string,
): z.infer<typeof meetingJoinTokenClaimsSchema> | null {
  try {
    const claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
    const parsedClaims = meetingJoinTokenClaimsSchema.safeParse(claims);
    return parsedClaims.success ? parsedClaims.data : null;
  } catch {
    return null;
  }
}
