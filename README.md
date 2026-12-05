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
- Where the agent uses it: [`apps/server/src/chain.ts`](apps/server/src/chain.ts) line 64 pays a creator whose ENSIP-31 preference names only Unichain at the address their name gives for that chain (ENSIP-11, line 65); `uniswapOption` (line 120) attaches the live quote. The pay step calls `payUniswap` from [`apps/server/src/runs.ts`](apps/server/src/runs.ts) line 58.
- First live payout: 0.69825 USDC to ETH for `kemi.eth`. Swap tx hash [`0x803eaea3…118a`](https://sepolia.uniscan.xyz/tx/0x803eaea3277bd22f6e2b48daf5d13419ffbb6ff80d78a47f36e9fc4771cc118a), transfer tx hash [`0x9edb7b93…3818`](https://sepolia.uniscan.xyz/tx/0x9edb7b93d4f38bd9a1a46e45751166ae50e90d384dd03249b5dcc8981d453818), receipt on Hedera topic `0.0.11718541` message 19.
- Addresses come from env (`UNISWAP_V4_QUOTER`, `UNISWAP_V4_STATEVIEW`, `UNICHAIN_USDC`, `UNISWAP_UNIVERSAL_ROUTER`, `PERMIT2`), declared in [`apps/server/src/env.ts`](apps/server/src/env.ts) lines 39 to 44.
- Feedback: [FEEDBACK.md](FEEDBACK.md). Developer Feedback Form: submitted on 6 Dec 2026 through [developers.uniswap.org/hackathon-feedback](https://developers.uniswap.org/hackathon-feedback).

### SaucerSwap (Hedera testnet)

- Quote by simulating the V2 router, then swap with a minimum out: [`packages/hedera/src/saucerswap.ts`](packages/hedera/src/saucerswap.ts) (`quoteSwap` line 54, `swapExactIn` line 101).
- The option and its live quote: [`apps/server/src/chain.ts`](apps/server/src/chain.ts) `swapOption` (line 94). Payment, re-quote, ceilings re-checked between quote and swap, then transfer: `paySwap` (line 122).
- The 0.5% slippage ceiling and `SLIPPAGE_EXCEEDED`: [`packages/agent/src/engine.ts`](packages/agent/src/engine.ts) line 173. Tests: [`packages/agent/test/swap.test.ts`](packages/agent/test/swap.test.ts).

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

MIT licensed.
