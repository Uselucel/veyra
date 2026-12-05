// PRD 5.4: each creator delegates to settler.veyra.eth the right to write exactly one record on their own
// name, the payout status (text key `veyra.status`), through the resolver's Enhanced Access Control.
//   node scripts/ens-delegate.mjs [label ...]      (default: every demo creator)
//   SETTLER_GAS=0.01 also sends that much Sepolia ETH from the owner to the settler for the writes.
// It then simulates the settler writing a different record on each name and expects the resolver to refuse.
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, toHex, parseEther, formatEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { packetToBytes } from "viem/ens";

const KEY = "veyra.status";
const labels = process.argv.slice(2).length ? process.argv.slice(2) : ["enzo", "amaka", "tobi", "dayo", "kemi"];
const keysDir = process.env.VEYRA_KEYS_DIR ?? join(homedir(), ".veyra-keys");
const keys = JSON.parse(readFileSync(join(keysDir, "keys.json"), "utf8"));
const owner = privateKeyToAccount(keys.owner);
const settler = privateKeyToAccount(keys.agent);
const transport = http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com");
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account: owner });
const abi = parseAbi([
  "function setText(bytes name, string key, string value)",
  "function grantSetterRoles(bytes setter, address account) returns (bool)",
  "function decodeSetter(bytes setter) pure returns (bytes arg, uint256 resource, uint256 roleBitmap)",
  "function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)",
]);
const dns = (name) => toHex(packetToBytes(name));

console.log(`settler ${settler.address}`);
if (process.env.SETTLER_GAS) {
  const hash = await wallet.sendTransaction({ to: settler.address, value: parseEther(process.env.SETTLER_GAS) });
  await pub.waitForTransactionReceipt({ hash });
  console.log(`gas to settler: ${process.env.SETTLER_GAS} ETH ${hash}`);
}
console.log(`settler balance ${formatEther(await pub.getBalance({ address: settler.address }))} ETH`);

for (const label of labels) {
  const name = `${label}.eth`;
  const file = join(keysDir, `ens-${label}.json`);
  if (!existsSync(file)) { console.log(`${name}: no resolver on file, skipped`); continue; }
  const resolver = JSON.parse(readFileSync(file, "utf8")).resolver;
  const setter = encodeFunctionData({ abi, functionName: "setText", args: [dns(name), KEY, ""] });
  const [, resource, role] = await pub.readContract({ address: resolver, abi, functionName: "decodeSetter", args: [setter] });
  if (!(await pub.readContract({ address: resolver, abi, functionName: "hasRoles", args: [resource, role, settler.address] }))) {
    const { request } = await pub.simulateContract({ account: owner, address: resolver, abi, functionName: "grantSetterRoles", args: [setter, settler.address] });
    const hash = await wallet.writeContract(request);
    const r = await pub.waitForTransactionReceipt({ hash });
    console.log(`${name}: granted ${KEY} to the settler, ${r.status} ${hash}`);
  } else console.log(`${name}: already granted`);
  // The other side of the delegation: any other record is refused.
  const other = await pub.simulateContract({ account: settler.address, address: resolver, abi, functionName: "setText", args: [dns(name), "description", "x"] })
    .then(() => "ALLOWED (wrong)").catch((e) => `refused (${e.cause?.data?.errorName ?? e.shortMessage?.split("\n")[0] ?? "reverted"})`);
  const own = await pub.simulateContract({ account: settler.address, address: resolver, abi, functionName: "setText", args: [dns(name), KEY, "check"] })
    .then(() => "allowed").catch((e) => `REFUSED (${e.shortMessage?.split("\n")[0]})`);
  console.log(`${name}: ${KEY} ${own}; description ${other}`);
}
