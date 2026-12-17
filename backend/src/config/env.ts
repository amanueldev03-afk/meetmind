import 'dotenv/config';
import { z } from 'zod';

const emptyToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalString = z.preprocess(emptyToUndefined, z.string().trim().min(1).optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.string().trim().url().optional());

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),

    DATABASE_URL: z.string().trim().min(1, 'DATABASE_URL is required.'),
    JWT_SECRET: z.string().trim().min(1, 'JWT_SECRET is required.'),

    TELEGRAM_BOT_TOKEN: z.string().trim().min(1, 'TELEGRAM_BOT_TOKEN is required.'),
    TELEGRAM_BOT_USERNAME: optionalString,
    TELEGRAM_WEBHOOK_URL: optionalUrl,
    TELEGRAM_WEBHOOK_SECRET: optionalString,

    LIVEKIT_URL: z.string().trim().url('LIVEKIT_URL must be a valid URL.'),
    LIVEKIT_API_KEY: z.string().trim().min(1, 'LIVEKIT_API_KEY is required.'),
    LIVEKIT_API_SECRET: z.string().trim().min(1, 'LIVEKIT_API_SECRET is required.'),
    LIVEKIT_EGRESS_S3_BUCKET: optionalString,
    LIVEKIT_EGRESS_S3_ACCESS_KEY: optionalString,
    LIVEKIT_EGRESS_S3_SECRET: optionalString,
    LIVEKIT_EGRESS_S3_REGION: optionalString,
    LIVEKIT_EGRESS_S3_ENDPOINT: optionalUrl,

    FRONTEND_URL: z.preprocess(
      emptyToUndefined,
      z.string().trim().url().default('http://localhost:5173'),
    ),
    ENABLE_DEV_LOGIN: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).optional()),
    ENABLE_IDENTIFIER_LOGIN: z.preprocess(emptyToUndefined, z.enum(['true', 'false']).optional()),

    CLOUDINARY_CLOUD_NAME: optionalString,
    CLOUDINARY_API_KEY: optionalString,
    CLOUDINARY_API_SECRET: optionalString,

    GEMINI_API_KEY: optionalString,
    OPENAI_API_KEY: optionalString,

    ARCJET_KEY: optionalString,
  })
  .superRefine((values, ctx) => {
    if (values.NODE_ENV === 'production' && values.TELEGRAM_WEBHOOK_URL) {
      if (!values.TELEGRAM_WEBHOOK_URL.startsWith('https://')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['TELEGRAM_WEBHOOK_URL'],
          message: 'TELEGRAM_WEBHOOK_URL must use HTTPS in production.',
        });
      }
      if (
        !values.TELEGRAM_WEBHOOK_SECRET ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(values.TELEGRAM_WEBHOOK_SECRET)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['TELEGRAM_WEBHOOK_SECRET'],
          message:
            'TELEGRAM_WEBHOOK_SECRET must be 1-256 characters of [A-Za-z0-9_-] when TELEGRAM_WEBHOOK_URL is set in production.',
        });
      }
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | undefined;

export function validateEnv(): AppEnv {
  if (cachedEnv) {
    return cachedEnv;
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

export const env = validateEnv();

