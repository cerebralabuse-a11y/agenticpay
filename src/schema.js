import { z } from 'zod';
export const atomic = z.string().regex(/^[1-9]\d{0,17}$/, 'Use a positive integer string in the configured currency atomic units');
export const prepareSchema = z.object({ merchantId: z.literal('csv-converter'), serviceId: z.literal('convert'), csv: z.string().min(1).max(16000), maxAmountAtomic: atomic }).strict();
export const paySchema = z.object({ purchaseId: z.uuid(), idempotencyKey: z.string().min(8).max(128).regex(/^[a-zA-Z0-9_-]+$/) }).strict();
export const ownerTransferSchema = z.object({ requestId: z.uuid(), grantId: z.uuid(), recipient: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/), amountAtomic: atomic }).strict();
export const grantSchema = z.object({ name: z.string().trim().min(1).max(80), totalAtomic: atomic, perPaymentAtomic: atomic, dailyAtomic: atomic, expiresAt: z.iso.datetime() }).strict().refine(v => new Date(v.expiresAt).getTime() > Date.now(), { message: 'Expiry must be in the future' }).refine(v => BigInt(v.perPaymentAtomic) <= BigInt(v.totalAtomic) && BigInt(v.dailyAtomic) <= BigInt(v.totalAtomic), { message: 'Per-payment and daily limits cannot exceed the total' });
