import { z } from 'zod';

export const adminGroupParamsSchema = z.object({
  groupId: z.string().uuid(),
});

export const adminUpdateGroupSchema = z
  .object({
    isSuspended: z.boolean().optional(),
    monthlyAiQuotaMinutes: z.number().int().min(0).optional(),
  })
  .refine(
    (value) =>
      value.isSuspended !== undefined || value.monthlyAiQuotaMinutes !== undefined,
    { message: 'Provide isSuspended or monthlyAiQuotaMinutes to update.' },
  );

export const adminUserParamsSchema = z.object({
  userId: z.string().uuid(),
});

export const adminBanUserSchema = z.object({
  isBanned: z.boolean(),
});

