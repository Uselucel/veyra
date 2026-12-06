# Veyra

Lucel proves a creator's views are real. Veyra decides how to pay them, executes it on Hedera on its own, and files a receipt anyone can check.

Live demo: **https://veyra.lucel.co**

Built at ETHGlobal Agentic Markets, 3 to 6 Dec 2026. Lucel is the existing product; Veyra is the part built during the event. During the event the agent settles against a signed fixture, not a live verification run: every payout on this page, the live ids included, used a result read from `fixtures/` and signed by the key at `verifier.veyra.eth`. The schema and the signature check are the real ones; only where the view count comes from is staged.

**Pre-event disclosure.** The repository was created on 1 Dec 2026 at 07:45 WAT holding only a LICENSE and a two-line README (a title and one sentence). Every line of project code begins with the first push at 18:48 WAT on 3 Dec, whose head was `ff09c48`. The history was rewritten after that push, so the same starting point now shows as `55137c6` (the PRD) and `01ed3e2` (the first code). GitHub's push log for the repository keeps the original record.

- Spec: [docs/PRD.md](docs/PRD.md)
- How the agent decides: [docs/agent.md](docs/agent.md)
- The result endpoint: `apps/issuer` serves `https://lucel.co/api/veyra/v1/results/<campaign>?creator=<ens>`. It answers `402` with a USDC price on Hedera, settles the agent's payment itself, and returns the result from `fixtures/` signed by the key at `verifier.veyra.eth`. `pnpm --filter @veyra/issuer account` creates its testnet account.

## Where the integrations live

### Uniswap v4 (Unichain Sepolia)

- Live quote: [`apps/server/src/uniswap.ts`](apps/server/src/uniswap.ts) lines 42 to 73 (`quoteUniswap`). It reads every fee tier through `StateView`, picks the deepest initialised pool by `getLiquidity` (line 59), quotes with `V4Quoter.quoteExactInputSingle` (line 64), and measures slippage against the pool price after its fee.
- The swap executes in `payUniswap` ([`apps/server/src/uniswap.ts`](apps/server/src/uniswap.ts) line 173). Permit2 approvals for the Universal Router (line 120, called at line 183), a fresh quote and the slippage ceiling (line 186), the payout ceilings re-checked (line 190), then `execute` with one `V4_SWAP` command (actions `SWAP_EXACT_IN_SINGLE`, `SETTLE_ALL`, `TAKE_ALL`, built at line 140) at line 196. What arrived is read from the PoolManager's `Swap` event (line 200) and sent to the creator's address at line 205.
- Where the agent uses it: [`apps/server/src/chain.ts`](apps/server/src/chain.ts) line 64 pays a creator whose ENSIP-31 preference names only Unichain at the address their name gives for that chain (ENSIP-11, line 65); `uniswapOption` (line 120) attaches the live quote. The pay step calls `payUniswap` from [`apps/server/src/runs.ts`](apps/server/src/runs.ts) line 59.
- First live payout: 0.69825 USDC to ETH for `kemi.eth`. Swap tx hash [`0x803eaea3…118a`](https://sepolia.uniscan.xyz/tx/0x803eaea3277bd22f6e2b48daf5d13419ffbb6ff80d78a47f36e9fc4771cc118a), transfer tx hash [`0x9edb7b93…3818`](https://sepolia.uniscan.xyz/tx/0x9edb7b93d4f38bd9a1a46e45751166ae50e90d384dd03249b5dcc8981d453818), receipt on Hedera topic `0.0.11718541` message 19.
- Addresses come from env (`UNISWAP_V4_QUOTER`, `UNISWAP_V4_STATEVIEW`, `UNICHAIN_USDC`, `UNISWAP_UNIVERSAL_ROUTER`, `PERMIT2`), declared in [`apps/server/src/env.ts`](apps/server/src/env.ts) lines 39 to 44.
- Feedback: [FEEDBACK.md](FEEDBACK.md). Developer Feedback Form: submitted on 5 Dec 2026 through [developers.uniswap.org/hackathon-feedback](https://developers.uniswap.org/hackathon-feedback).

### SaucerSwap (Hedera testnet)

- Quote by simulating the V2 router, then swap with a minimum out: [`packages/hedera/src/saucerswap.ts`](packages/hedera/src/saucerswap.ts) (`quoteSwap` line 54, `swapExactIn` line 101).
- The option and its live quote: [`apps/server/src/chain.ts`](apps/server/src/chain.ts) `swapOption` (line 106). Payment, re-quote, ceilings re-checked between quote and swap, then transfer: `paySwap` (line 134).
- The 0.5% slippage ceiling and `SLIPPAGE_EXCEEDED`: [`packages/agent/src/engine.ts`](packages/agent/src/engine.ts) line 175. Tests: [`packages/agent/test/swap.test.ts`](packages/agent/test/swap.test.ts).
- First live payout: run `run_a4c504d64131`, 0.33075 USDC swapped to 0.327096 tSTOCK (HTS token `0.0.11720127`) for `dayo.eth` at `0.0.11747230`. Swap [`0.0.11718537@1796488197.076112598`](https://hashscan.io/testnet/transaction/0.0.11718537@1796488197.076112598), transfer [`0.0.11718537@1796488196.068204497`](https://hashscan.io/testnet/transaction/0.0.11718537@1796488196.068204497), receipt on Hedera topic [`0.0.11718541`](https://hashscan.io/testnet/topic/0.0.11718541) message 14 ([mirror node](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11718541/messages/14)).

### ENS (Sepolia, chain 11155111)

Every name resolves on Sepolia through the Universal Resolver at `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`. The agent's names are `veyra.eth`, `settler.veyra.eth`, `treasury.veyra.eth` and `verifier.veyra.eth`; the creators are `enzo.eth`, `amaka.eth`, `tobi.eth`, `dayo.eth` and `kemi.eth`. Each has its own ENS v2 `PermissionedResolver`.

- Universal Resolver read: [`packages/ens/src/index.ts`](packages/ens/src/index.ts) `resolveCall` line 38, the `resolve` call at line 44. Every text, data and address read goes through it.
- ENSIP-11 address resolution: `evmCoinType` line 66, read by `getAddr` line 59. [`apps/server/src/chain.ts`](apps/server/src/chain.ts) line 65 reads a creator's Unichain address with it.
- ENSIP-31 payout preferences: `readPayoutProfile` line 112 reads the `payment-preference` record (line 120) and `parse7930List` (line 80) parses its ERC-7930 entries into chain and asset. `chain.ts` `resolveCreator` (line 59) turns them into route options.
- ENSIP-28 name-owned accounts: `readOwnedAccounts` line 213 and `verifyConsent` line 189 check the EIP-712 consent before a Hedera account counts. Set by [`scripts/ens-agent-identity.mjs`](scripts/ens-agent-identity.mjs) `declareHedera` (line 80) for the settler and treasury, and by [`scripts/ens-creator.mjs`](scripts/ens-creator.mjs) lines 66 and 67 for each creator.
- ENSIP-26 agent records: [`scripts/ens-records.mjs`](scripts/ens-records.mjs) sets `agent-context` (line 39) and `agent-endpoint[web]` (line 40) on `settler.veyra.eth`.
- ERC-8004: the settler is entry 11766 in the identity registry `0x8004A818BFB912233c491871b3d84c89A494BD9e` on Sepolia. The ENSIP-25 record `agent-registration[<ERC-7930 registry>][11766]` is set at [`scripts/ens-agent-identity.mjs`](scripts/ens-agent-identity.mjs) line 103. `verifyRegistryEntry` ([`packages/ens/src/index.ts`](packages/ens/src/index.ts) line 247) reads that record, the registry's `ownerOf` and `tokenURI`, and `chain.ts` line 228 shows the result on the Agent page.
- Enhanced Access Control: each creator grants the settler setter rights on one record only, `veyra.status`, with `grantSetterRoles` ([`scripts/ens-delegate.mjs`](scripts/ens-delegate.mjs) line 47; granted on all five creators). After each paid run the agent writes it ([`apps/server/src/runs.ts`](apps/server/src/runs.ts) `statusStep` line 117, through [`apps/server/src/ens-status.ts`](apps/server/src/ens-status.ts) `writeStatus` line 53). Writing any other record is refused by the resolver with `EACUnauthorizedAccountRoles`; the Rules page's Try to break it card runs that check live (`tryOtherRecord` line 37). First live write: `veyra.status` on `enzo.eth`, Sepolia tx hash [`0x33003d8b…4355`](https://sepolia.etherscan.io/tx/0x33003d8b07c12a79ed4fef1cafdc6b99fb05f159d632bdd8e833e8b36de24355), receipt on topic `0.0.11718541` message 22.

## Hedera Agent Kit plugin

`veyra-settle` lets any [Hedera Agent Kit](https://github.com/hashgraph/hedera-agent-kit-js) agent settle a gig through Veyra. It wraps the settle run this server already serves: the calling agent names the gig, and Veyra fixes the amount and the recipient, picks the route, pays and files the receipt.

```ts
import { veyraSettlePlugin } from "@veyra/agent-kit";
const toolkit = new HederaLangchainToolkit({ client, configuration: { plugins: [veyraSettlePlugin()] } });
```

Code: [`packages/agent-kit/src/index.ts`](packages/agent-kit/src/index.ts). It matches the kit's `Plugin` and `Tool` shapes without depending on the kit, and its tests are in [`packages/agent-kit/test`](packages/agent-kit/test).

## Demo pool

Twelve unpaid gigs, one payout per Settle press. To top it back up on the server:

```bash
cd ~/veyra-app && FIXTURES_DIR=~/veyra-data/fixtures node seed-pool.mjs 12
```

## Funding

All testnet. Send to these to keep the demo running.

- Hedera treasury `0.0.11718537`, EVM alias `0x2d021e6b5816b766e9d0c96a827fe6794badd601`. Pays creators in USDC (`0.0.429274`) and pays for each guest account it creates. HBAR from the [Hedera portal faucet](https://portal.hedera.com/faucet), testnet USDC from the [Circle faucet](https://faucet.circle.com/) (Hedera Testnet).
- Agent wallet `0.0.11718533`, EVM alias `0xde1817ba97ddb408676ffe7c6aa62a9e1c7c7459`. Pays for each signed result it reads and each route call, in USDC. Same two faucets.
- Unichain Sepolia treasury `0x92878adCa52003EC8e9e88ad51D6F4aa00de0022`. Pays the Uniswap swap and gas. ETH from Sepolia over [Superbridge](https://superbridge.app/unichain-sepolia) or a faucet on the [Unichain faucet list](https://docs.unichain.org/docs/tools/faucets), USDC from the [Circle faucet](https://faucet.circle.com/) (Unichain Sepolia).

## What happens next

- Veyra runs on testnet today, with real transactions on Hedera and Unichain.
- Next is running it against real payout volume from Lucel, with the rules and the daily ceiling unchanged.
- After that it goes into Lucel itself as the settlement layer behind every creator payout on mainnet.
- Lucel is the infrastructure for influence. Veyra is how the money moves through it.

MIT licensed.
