import jwt, { type SignOptions } from 'jsonwebtoken';

export function getJwtSecret(): string | undefined {
  return process.env.JWT_SECRET;
}

export function signAuthToken(
  userId: string,
  secret: string,
  expiresIn: SignOptions['expiresIn'] = '7d',
): string {
  return jwt.sign({}, secret, { subject: userId, expiresIn });
}
