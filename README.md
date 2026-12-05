# Veyra

Lucel proves a creator's views are real. Veyra decides how to pay them, executes it on Hedera on its own, and files a receipt anyone can check.

Live demo: **https://veyra.lucel.co**

Built at ETHGlobal Agentic Markets, 3 to 6 Dec 2026. Lucel is the existing product; Veyra is the part built during the event. The verification input is a signed fixture during the event.

- Spec: [docs/PRD.md](docs/PRD.md)
- How the agent decides: [docs/agent.md](docs/agent.md)
- The result endpoint: `apps/issuer` serves `https://lucel.co/api/veyra/v1/results/<campaign>?creator=<ens>`. It answers `402` with a USDC price on Hedera, settles the agent's payment itself, and returns the result from `fixtures/` signed by the key at `verifier.veyra.eth`. `pnpm --filter @veyra/issuer account` creates its testnet account.

## Where the integrations live

### Uniswap v4 (Unichain Sepolia)

- Live quote: [`apps/server/src/uniswap.ts`](apps/server/src/uniswap.ts) lines 39 to 70 (`quoteUniswap`). It picks the deepest initialised pool through `StateView` (line 56), quotes with `V4Quoter.quoteExactInputSingle` (line 58), and measures slippage against the pool price after its fee. The quoter's nested ABI is at line 15.
- Where the agent uses it: [`apps/server/src/chain.ts`](apps/server/src/chain.ts) line 70 offers the route when a creator's ENSIP-31 preference names an EVM chain, and `uniswapOption` (line 109) attaches the live quote.
- Addresses come from env (`UNISWAP_V4_QUOTER`, `UNISWAP_V4_STATEVIEW`, `UNICHAIN_USDC`), declared in [`apps/server/src/env.ts`](apps/server/src/env.ts) line 39.
- Not live: the swap itself. Paying the Uniswap route is refused with nothing spent ([`apps/server/src/runs.ts`](apps/server/src/runs.ts) line 56).
- Feedback: [FEEDBACK.md](FEEDBACK.md). Developer Feedback Form: [PLACEHOLDER: link once submitted].

### SaucerSwap (Hedera testnet)

- Quote by simulating the V2 router, then swap with a minimum out: [`packages/hedera/src/saucerswap.ts`](packages/hedera/src/saucerswap.ts) (`quoteSwap` line 54, `swapExactIn` line 101).
- The option and its live quote: [`apps/server/src/chain.ts`](apps/server/src/chain.ts) `swapOption` (line 94). Payment, re-quote, ceilings re-checked between quote and swap, then transfer: `paySwap` (line 122).
- The 0.5% slippage ceiling and `SLIPPAGE_EXCEEDED`: [`packages/agent/src/engine.ts`](packages/agent/src/engine.ts) line 173. Tests: [`packages/agent/test/swap.test.ts`](packages/agent/test/swap.test.ts).

## Demo pool

Twelve unpaid gigs, one payout per Settle press. To top it back up on the server:

```bash
cd ~/veyra-app && FIXTURES_DIR=~/veyra-data/fixtures node seed-pool.mjs 12
```

MIT licensed.
