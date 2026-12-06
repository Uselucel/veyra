import { z } from "zod";

const opt = z.string().trim().min(1).optional().catch(undefined);
const Env = z.object({
  NODE_ENV: z.string().default("production"),
  PORT: z.coerce.number().default(3000),
  PUBLIC_URL: z.string().url().default("https://veyra.lucel.co"),
  DATABASE_URL: opt,
  HASH_SALT: opt,

  HEDERA_NETWORK: z.enum(["testnet", "mainnet"]).default("testnet"),
  AGENT_ACCOUNT_ID: opt,
  AGENT_PRIVATE_KEY: opt,
  // Must be a different account from the agent (PRD 8).
  TREASURY_ACCOUNT_ID: opt,
  TREASURY_PRIVATE_KEY: opt,
  PAYOUT_TOKEN_ID: z.string().default("0.0.429274"),
  RECEIPTS_TOPIC_ID: opt,
  SETTLER_CONTRACT_ID: opt,

  // SaucerSwap V2 on Hedera testnet (docs.saucerswap.finance, contract deployments).
  SAUCERSWAP_ROUTER: z.string().regex(/^0\.0\.\d+$/).default("0.0.1414040"),
  SAUCERSWAP_FACTORY: z.string().regex(/^0\.0\.\d+$/).default("0.0.1197038"),

  RESULT_ENDPOINT: z.string().url().default("https://lucel.co/api/veyra/v1/results"),
  // Lucel's reasoning endpoint: one route decision per run, paid over x402. Veyra holds no credential for it.
  ROUTE_ENDPOINT: z.string().url().default("https://lucel.co/api/veyra/v1/route"),
  ROUTE_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),

  SEPOLIA_RPC_URL: z.string().url().default("https://ethereum-sepolia-rpc.publicnode.com"),
  ENS_ROOT: z.string().default("veyra.eth"),
  // ERC-8004 identity registry entry for the settler (BATCH_24 Part 2). Address from env, never source.
  AGENT_REGISTRY: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().catch(undefined),
  AGENT_ID: z.string().regex(/^[0-9]+$/).optional().catch(undefined),
  // Guest names under veyra.eth: a key that may only register there, the subregistry, and the resolver only guest names use.
  MINTER_PRIVATE_KEY: opt,
  GUEST_REGISTRY: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().catch(undefined),
  GUEST_RESOLVER: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().catch(undefined),
  // ENS Reverse Registrar on Sepolia: a wallet that claims a name sets it as its primary name there.
  ENS_REVERSE_REGISTRAR: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().catch(undefined),
  GUEST_POOL: z.coerce.number().int().min(4).max(60).default(20),
  // HBAR the treasury keeps for payouts; minting a guest account stops below it.
  GUEST_HBAR_FLOOR: z.coerce.number().min(0).default(10),
  // The issuer's folder of demo results; guest gigs write theirs here.
  FIXTURES_DIR: opt,


  UNICHAIN_RPC_URL: z.string().url().default("https://sepolia.unichain.org"),
  // Uniswap v4 on Unichain Sepolia (developers.uniswap.org, v4 deployments). Set on the host, never in source.
  UNISWAP_V4_QUOTER: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().catch(undefined),
  UNISWAP_V4_STATEVIEW: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().catch(undefined),
  UNICHAIN_USDC: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().catch(undefined),
  // The Universal Router whose V4 ExactInputSingleParams has no minHopPriceX36 (the original deployment, not 2.1.2).
  UNISWAP_UNIVERSAL_ROUTER: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().catch(undefined),
  PERMIT2: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().catch(undefined),
  // The EVM treasury on Unichain Sepolia: pays the swap and sends what it buys to the creator.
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
