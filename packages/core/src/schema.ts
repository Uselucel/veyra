import { z } from "zod";

const ensName = z
  .string()
  .min(3)
  .max(255)
  .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/, "lower-case .eth name");

export const VerifiedResultSchema = z.strictObject({
  schema: z.literal("veyra.verified-result/v1"),
  campaignId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  creator: z.strictObject({ ens: ensName }),
  post: z.strictObject({
    platform: z.enum(["x", "youtube", "twitch", "tiktok", "instagram"]),
    url: z.string().url().max(500).startsWith("https://"),
  }),
  verifiedViews: z.number().int().nonnegative().max(1_000_000_000),
  rate: z.strictObject({
    type: z.literal("cpm"),
    amountMinor: z.number().int().nonnegative().max(1_000_000_000_000),
    currency: z.literal("USD"),
    decimals: z.literal(6),
  }),
  creatorShareBps: z.number().int().min(0).max(10_000),
  verifiedAt: z.string().datetime({ offset: false }),
  verifier: ensName,
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});

export type VerifiedResult = z.infer<typeof VerifiedResultSchema>;
export type UnsignedResult = Omit<VerifiedResult, "signature">;

export const RESULT_SCHEMA_ID = "veyra.verified-result/v1" as const;

export const verifiedResultJsonSchema = () => ({
  $id: "https://veyra.lucel.co/schema/verified-result/v1.json",
  title: RESULT_SCHEMA_ID,
  ...z.toJSONSchema(VerifiedResultSchema),
});
