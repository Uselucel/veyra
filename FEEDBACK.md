# Uniswap developer feedback

From building Veyra at ETHGlobal Agentic Markets, 3 to 6 Dec 2026. Veyra is a settlement agent: when a creator's ENS payment preference names an EVM chain, it quotes a Uniswap v4 swap on Unichain Sepolia (chain 1301) before choosing how to pay. The quote is live in `apps/server/src/uniswap.ts`. The swap itself did not land in time; the last section says why.

## What worked

- `V4Quoter.quoteExactInputSingle` through a plain `eth_call` returns `(amountOut, gasEstimate)` directly. On the USDC/ETH 0.3% pool, 1 USDC quoted 0.000252056 ETH, within 1 basis point of the pool's spot price after its fee. Once the call was shaped right it was reliable.
- `StateView` makes reading `slot0` and liquidity for a pool id easy, without touching the PoolManager's storage layout.

## Friction, in the order we hit it

1. **The deployments page moves.** `docs.uniswap.org/contracts/v4/deployments` answers a 301 to `developers.uniswap.org`, then a 303 to an `llms.mdx` page. Fine in a browser, surprising in a script or an agent's fetch tool.
2. **Names differ between docs and code.** The docs table says "Quoter"; the contract and the periphery repo call it `V4Quoter`. We searched for the wrong name first.
3. **Two Universal Routers for chain 1301**, with no line saying which one to use for v4. We had to read bytecode sizes and release notes to guess.
4. **Native ETH sorts first.** With `address(0)` as `currency0`, a USDC to ETH swap is `zeroForOne = false`. Obvious once seen, easy to get backwards, and the quoter happily returns a number either way for a pool that exists.
5. **The quoter takes one nested tuple** `((PoolKey), bool, uint128, bytes)`. A flat ABI, which is what most quick examples show, fails to encode. A copy-paste ABI fragment for each quoter function on the docs page would have saved us a while.
6. **Testnet fee tiers sit far apart in price.** The same USDC/ETH pair quoted about 3x more ETH on the 0.05% tier than on the 0.3% tier, because the 0.05% pool is off market. An agent that picks the cheapest fee or the best quote gets a price that would never fill on mainnet. We now pick the deepest pool by `getLiquidity` and say so in a comment.
7. **Empty pools fail opaquely.** Pools that are initialised with zero liquidity revert through the quoter as `UnexpectedRevertBytes(0x7c9c6e8f…)` (that is `PriceLimitAlreadyExceeded`) and `UnexpectedRevertBytes(0x7a5ed734…)` (`NotEnoughLiquidity(poolId)`). We decoded both by hashing selectors by hand. Surfacing the inner error name, or listing the wrapped selectors in the docs, would help.
8. **`getSlot0` returns zeros for a pool that does not exist** instead of reverting. That is defensible, but it means "no pool" and "pool at price zero" look the same unless you also check liquidity.

## Why the swap did not land

Execution needs an EVM treasury on Unichain Sepolia holding USDC and ETH for gas, plus Permit2 approvals and a Universal Router `V4_SWAP` command sequence. Funding that treasury needed a faucet with a bot check our automation cannot pass, and the Hedera route (SaucerSwap, the primary DeFi action in our spec) came first. So the agent offers the Uniswap route with its live quote, and paying it is refused with nothing spent. The quote, the slippage measure against the pool price and the pool choice are the parts we would keep.

## What would have helped most

A single page per chain with every v4 address, the recommended router, and a working quote call (ABI fragment and arguments) for one real testnet pool.
