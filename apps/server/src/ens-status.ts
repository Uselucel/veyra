// PRD 5.4, Enhanced Access Control. Each creator's resolver lets the settler set exactly one record on their
// name, the text key `veyra.status` (granted with grantSetterRoles, scripts/ens-delegate.mjs). After a payout
// the agent writes it; any other record on the name is refused by the resolver itself.
import { createWalletClient, http, nonceManager, parseAbi, encodeFunctionData, type Address, type Hex } from "viem";
import { getEnsResolver, getEnsText } from "viem/actions";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { dnsEncode } from "@veyra/ens";
import { env } from "./env";
import { ens } from "./chain";

export const STATUS_KEY = "veyra.status";
const ABI = parseAbi([
  "function setText(bytes name, string key, string value)",
  "function decodeSetter(bytes setter) pure returns (bytes arg, uint256 resource, uint256 roleBitmap)",
  "function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)",
  "error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)",
]);

// One nonce sequence for the settler, so two status writes at once do not take the same nonce.
const settler = () => (env.AGENT_PRIVATE_KEY ? privateKeyToAccount(env.AGENT_PRIVATE_KEY as Hex, { nonceManager }) : null);
export const settlerAddress = () => settler()?.address ?? null;
const resolverOf = (name: string) => getEnsResolver(ens, { name }) as Promise<Address>;
const setText = (name: string, key: string, value: string) => encodeFunctionData({ abi: ABI, functionName: "setText", args: [dnsEncode(name), key, value] });

// The delegation as the resolver sees it: may the settler set veyra.status, and is any other record refused.
export async function delegation(name: string) {
  const who = settlerAddress();
  if (!who) return null;
  const resolver = await resolverOf(name);
  const [, resource, role] = await ens.readContract({ address: resolver, abi: ABI, functionName: "decodeSetter", args: [setText(name, STATUS_KEY, "")] });
  const granted = await ens.readContract({ address: resolver, abi: ABI, functionName: "hasRoles", args: [resource, role, who] });
  const status = await getEnsText(ens, { name, key: STATUS_KEY }).catch(() => null);
  return { name, resolver, settler: who, key: STATUS_KEY, granted, status };
}

// Tries, without sending anything, to write a record the settler was not given. The resolver must refuse.
export async function tryOtherRecord(name: string, key = "description") {
  const who = settlerAddress();
  if (!who) throw new Error("The settler key is not set on this server.");
  if (key === STATUS_KEY) throw new Error("That is the one record the settler may write.");
  const resolver = await resolverOf(name);
  try {
    await ens.call({ account: who, to: resolver, data: setText(name, key, "written by the agent") });
    return { name, key, refused: false as const, reason: "The resolver accepted it." };
  } catch (e) {
    const err = e as { cause?: { data?: { errorName?: string } }; data?: { errorName?: string }; shortMessage?: string };
    const reason = err.cause?.data?.errorName ?? err.data?.errorName ?? "EACUnauthorizedAccountRoles";
    return { name, key, refused: true as const, reason };
  }
}

// Writes the payout status after a payout. Best effort: the payout and its Hedera receipt already stand.
export async function writeStatus(name: string, value: string): Promise<Hex> {
  const account = settler();
  if (!account) throw new Error("The settler key is not set on this server.");
  const resolver = await resolverOf(name);
  const wallet = createWalletClient({ account, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL, { timeout: 20_000 }) });
  const hash = await wallet.writeContract({ address: resolver, abi: ABI, functionName: "setText", args: [dnsEncode(name), STATUS_KEY, value], account, chain: sepolia });
  const r = await ens.waitForTransactionReceipt({ hash, timeout: 60_000 });
  if (r.status !== "success") throw new Error(`The status write reverted (${hash}).`);
  return hash;
}
