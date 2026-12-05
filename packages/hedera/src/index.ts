import {
  AccountCreateTransaction,
  AccountId,
  Client,
  TokenAssociateTransaction,
  PrivateKey,
  TokenId,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
  TransferTransaction,
  Status,
  type TransactionReceipt,
} from "@hiero-ledger/sdk";
import { VeyraError } from "@veyra/core";

export type HederaNetwork = "testnet" | "mainnet";

export const MIRROR: Record<HederaNetwork, string> = {
  testnet: "https://testnet.mirrornode.hedera.com",
  mainnet: "https://mainnet.mirrornode.hedera.com",
};
export const HASHSCAN: Record<HederaNetwork, string> = {
  testnet: "https://hashscan.io/testnet",
  mainnet: "https://hashscan.io/mainnet",
};
export const HEDERA_CHAIN_ID: Record<HederaNetwork, number> = { testnet: 296, mainnet: 295 };

export function parseKey(raw: string): PrivateKey {
  const k = raw.trim();
  if (k.startsWith("302")) return PrivateKey.fromStringDer(k);
  return PrivateKey.fromStringECDSA(k.replace(/^0x/, ""));
}

export function makeClient(network: HederaNetwork, operatorId: string, operatorKey: string): Client {
  const client = network === "mainnet" ? Client.forMainnet() : Client.forTestnet();
  client.setOperator(AccountId.fromString(operatorId), parseKey(operatorKey));
  client.setRequestTimeout(30_000);
  client.setMaxAttempts(5);
  return client;
}

export function entityToEvm(id: string): `0x${string}` {
  const [shard, realm, num] = id.split(".").map((x) => BigInt(x));
  if (shard === undefined || realm === undefined || num === undefined) throw new Error(`bad entity id ${id}`);
  const hex = shard.toString(16).padStart(8, "0") + realm.toString(16).padStart(16, "0") + num.toString(16).padStart(16, "0");
  return `0x${hex}` as `0x${string}`;
}

type MirrorAccount = { account: string; evm_address: string | null; key?: { _type: string; key: string } };

export async function accountForEvm(network: HederaNetwork, evm: string): Promise<string | null> {
  const res = await fetch(`${MIRROR[network]}/api/v1/accounts/${evm.toLowerCase()}`, { signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new VeyraError("ENS_UNRESOLVED", `Mirror node answered ${res.status}.`);
  const j = (await res.json()) as MirrorAccount;
  return j.account ?? null;
}

export async function evmForAccount(network: HederaNetwork, id: string): Promise<string | null> {
  const res = await fetch(`${MIRROR[network]}/api/v1/accounts/${id}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  const j = (await res.json()) as MirrorAccount;
  return j.evm_address ?? null;
}

export async function isAssociated(network: HederaNetwork, accountId: string, tokenId: string): Promise<boolean> {
  const res = await fetch(`${MIRROR[network]}/api/v1/accounts/${accountId}/tokens?token.id=${tokenId}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return false;
  const j = (await res.json()) as { tokens: { token_id: string }[] };
  if (j.tokens.some((t) => t.token_id === tokenId)) return true;
  // -1 means unlimited automatic associations, so the transfer associates on arrival.
  const acc = await fetch(`${MIRROR[network]}/api/v1/accounts/${accountId}`, { signal: AbortSignal.timeout(10_000) });
  if (!acc.ok) return false;
  const a = (await acc.json()) as { max_automatic_token_associations?: number };
  return a.max_automatic_token_associations === -1;
}

export async function tokenBalance(network: HederaNetwork, accountId: string, tokenId: string): Promise<bigint> {
  const res = await fetch(`${MIRROR[network]}/api/v1/accounts/${accountId}/tokens?token.id=${tokenId}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return 0n;
  const j = (await res.json()) as { tokens: { token_id: string; balance: number }[] };
  const t = j.tokens.find((x) => x.token_id === tokenId);
  return t ? BigInt(t.balance) : 0n;
}

export type TransferResult = { transactionId: string; status: string; consensusAt?: string };

export async function htsTransfer(args: {
  client: Client;
  tokenId: string;
  from: string;
  fromKey: string;
  to: string;
  amountMinor: bigint;
  memo: string;
}): Promise<TransferResult> {
  const tx = new TransferTransaction()
    .addTokenTransfer(TokenId.fromString(args.tokenId), AccountId.fromString(args.from), -Number(args.amountMinor))
    .addTokenTransfer(TokenId.fromString(args.tokenId), AccountId.fromString(args.to), Number(args.amountMinor))
    .setTransactionMemo(args.memo.slice(0, 100))
    .freezeWith(args.client);
  const signed = await tx.sign(parseKey(args.fromKey));
  let receipt: TransactionReceipt;
  const resp = await signed.execute(args.client);
  try {
    receipt = await resp.getReceipt(args.client);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("TOKEN_NOT_ASSOCIATED")) throw new VeyraError("TOKEN_NOT_ASSOCIATED", "The creator's account is not set up for this token.");
    throw new VeyraError("PAY_FAILED", `Transfer failed: ${msg}`, { transactionId: resp.transactionId.toString() });
  }
  if (receipt.status !== Status.Success) {
    throw new VeyraError("PAY_FAILED", `Transfer status ${receipt.status.toString()}`, { transactionId: resp.transactionId.toString() });
  }
  return { transactionId: resp.transactionId.toString(), status: receipt.status.toString() };
}

// A new account whose EVM address is its own ECDSA key's, set up to receive one token. The payer is the
// client's operator. The key comes back so the caller can sign with it once; it is not kept.
export async function createAccountFor(client: Client, tokenId: string): Promise<{ accountId: string; evm: `0x${string}`; key: `0x${string}` }> {
  const key = PrivateKey.generateECDSA();
  const create = await new AccountCreateTransaction().setECDSAKeyWithAlias(key).setMaxAutomaticTokenAssociations(0).freezeWith(client).sign(key);
  const receipt = await (await create.execute(client)).getReceipt(client);
  if (receipt.status !== Status.Success || !receipt.accountId) throw new VeyraError("PAY_FAILED", `Account create status ${receipt.status.toString()}`);
  const accountId = receipt.accountId.toString();
  const assoc = await new TokenAssociateTransaction().setAccountId(accountId).setTokenIds([TokenId.fromString(tokenId)]).freezeWith(client).sign(key);
  const r2 = await (await assoc.execute(client)).getReceipt(client);
  if (r2.status !== Status.Success) throw new VeyraError("PAY_FAILED", `Token associate status ${r2.status.toString()}`);
  return { accountId, evm: `0x${key.publicKey.toEvmAddress()}`, key: `0x${key.toStringRaw()}` };
}

export async function createTopic(client: Client, memo: string, submitKey?: string): Promise<string> {
  const tx = new TopicCreateTransaction().setTopicMemo(memo);
  if (submitKey) tx.setSubmitKey(parseKey(submitKey).publicKey);
  const r = await (await tx.execute(client)).getReceipt(client);
  if (!r.topicId) throw new Error("no topic id");
  return r.topicId.toString();
}

export async function hcsWrite(client: Client, topicId: string, message: Record<string, unknown>, submitKey?: string): Promise<{ sequence: number; transactionId: string }> {
  const body = JSON.stringify(message);
  if (body.length > 1024) throw new Error("HCS message over 1 KB; trim it");
  let tx = new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(body).freezeWith(client);
  if (submitKey) tx = await tx.sign(parseKey(submitKey));
  const resp = await tx.execute(client);
  const r = await resp.getReceipt(client);
  return { sequence: Number(r.topicSequenceNumber ?? 0), transactionId: resp.transactionId.toString() };
}

export function hashscanTx(network: HederaNetwork, txId: string): string {
  return `${HASHSCAN[network]}/transaction/${txId}`;
}
export function hashscanTopic(network: HederaNetwork, topicId: string, seq?: number): string {
  return seq ? `${HASHSCAN[network]}/topic/${topicId}/message/${seq}` : `${HASHSCAN[network]}/topic/${topicId}`;
}
export * from "./saucerswap";
