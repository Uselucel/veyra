import { z } from "zod";

/**
 * Server env. Keys live in host env vars only (PRD 8): never in the repo,
 * the browser or a model prompt. Everything on-chain is optional so the
 * site still opens on the gate before the accounts exist; each missing
 * piece shows as "not set up yet" rather than being faked.
 */
const opt = z.string().trim().min(1).optional().catch(undefined);
const Env = z.object({
  NODE_ENV: z.string().default("production"),
  PORT: z.coerce.number().default(3000),
  PUBLIC_URL: z.string().url().default("https://veyra.lucel.co"),
  DATABASE_URL: opt,
  HASH_SALT: opt,

  HEDERA_NETWORK: z.enum(["testnet", "mainnet"]).default("testnet"),
  /** The agent's own account: pays x402 reads, operates the settler contract. */
  AGENT_ACCOUNT_ID: opt,
  AGENT_PRIVATE_KEY: opt,
  /** The treasury the float leaves from. A different account from the agent. */
  TREASURY_ACCOUNT_ID: opt,
  TREASURY_PRIVATE_KEY: opt,
  /** HTS token the treasury pays in (testnet USDC 0.0.429274). */
  PAYOUT_TOKEN_ID: z.string().default("0.0.429274"),
  RECEIPTS_TOPIC_ID: opt,
  /** Settler contract on Hedera that enforces the allowlist and ceilings (Part 4). */
  SETTLER_CONTRACT_ID: opt,

  /** Lucel's verified-result endpoint. Paid over x402, no key. */
  RESULT_ENDPOINT: z.string().url().default("https://lucel.co/api/veyra/v1/results"),

  SEPOLIA_RPC_URL: z.string().url().default("https://ethereum-sepolia-rpc.publicnode.com"),
  ENS_ROOT: z.string().default("veyra.eth"),

  ANTHROPIC_API_KEY: opt,
  AGENT_MODEL: z.string().default("claude-sonnet-5-5"),

  UNICHAIN_RPC_URL: z.string().url().default("https://sepolia.unichain.org"),
  EVM_TREASURY_PRIVATE_KEY: opt,
});

export type ServerEnv = z.infer<typeof Env>;
export const env: ServerEnv = Env.parse(process.env);

export const names = {
  root: env.ENS_ROOT,
  settler: `settler.${env.ENS_ROOT}`,
  treasury: `treasury.${env.ENS_ROOT}`,
  verifier: `verifier.${env.ENS_ROOT}`,
};
