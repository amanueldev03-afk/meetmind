import { z } from 'zod';

export const telegramLoginSchema = z
  .object({
    id: z.union([z.number().int().positive().safe(), z.string().regex(/^\d+$/)]),
    first_name: z.string().min(1),
    last_name: z.string().optional(),
    username: z.string().optional(),
    photo_url: z.string().url().optional(),
    auth_date: z.number().int().positive(),
    hash: z.string().regex(/^[a-f\d]{64}$/i),
  })
  .passthrough();

export const devLoginSchema = z.object({
  identifier: z.string().min(1).optional(),
  telegramId: z.union([z.number(), z.string()]).optional(),
}).refine((value) => value.identifier !== undefined || value.telegramId !== undefined);

export const exchangeMeetingCodeSchema = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export const jwtPayloadSchema = z.object({
  sub: z.string().uuid(),
});