import type { ArcjetNode, ArcjetNodeRequest } from '@arcjet/node';

export type MeetMindArcjetClient = ArcjetNode<Record<string, unknown> & { requested: number }>;

let cachedClient: MeetMindArcjetClient | undefined;
let cachedKey: string | undefined;

export function isArcjetEnabled(): boolean {
  return Boolean(process.env.ARCJET_KEY?.trim());
}

export async function getArcjetClient(): Promise<MeetMindArcjetClient | null> {
  const key = process.env.ARCJET_KEY?.trim();
  if (!key) {
    return null;
  }

  if (cachedClient && cachedKey === key) {
    return cachedClient;
  }

  const { default: arcjet, shield, tokenBucket } = await import('@arcjet/node');
  cachedClient = arcjet({
    key,
    characteristics: ['ip.src'],
    rules: [
      shield({ mode: 'LIVE' }),
      tokenBucket({
        mode: 'LIVE',
        refillRate: 30,
        interval: 60,
        capacity: 60,
      }),
    ],
  });
  cachedKey = key;
  return cachedClient;
}

export type { ArcjetNodeRequest };

