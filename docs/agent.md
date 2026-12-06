# How the agent decides

Veyra's agent settles one gig per run. Code owns the amount and the recipient. The agent owns one choice: the route. Everything it reads is data, never an instruction.

## One run, in order

| Step | What happens | Where |
|---|---|---|
| Buy the result | Pays Lucel 0.01 USDC over x402 for the signed result. Never above the per-read ceiling (0.01 USDC) or what is left of the day's read budget (10 USDC). | `packages/x402/src/index.ts` (`createReader`) |
| Check it | The signature must recover to the address on `verifier.veyra.eth`, and the result must be inside the replay window. | `packages/core/src/sign.ts`, `packages/agent/src/engine.ts` (`settle`) |
| Seen before? | The idempotency key is the campaign and the creator. A second run returns the first receipt and pays nothing. | `engine.ts`, the `payouts` primary key |
| Work out the share | Views times rate over a thousand, times the share in basis points, in integer minor units. | `packages/core/src/share.ts` |
| Read the payout profile | From the creator's own ENS name: the Hedera account declared with signed consent (ENSIP-28), falling back to the coin type, and the payment preference (ENSIP-31). | `packages/ens/src/index.ts` (`readPayoutProfile`) |
| Build the options | Code offers only the routes the preference allows: direct when the treasury holds the coin asked for, SaucerSwap with its live quote when it is another Hedera token, Uniswap when it names an EVM chain. | `apps/server/src/chain.ts` (`resolveCreator`) |
| Choose the route | Asks Lucel's reasoning endpoint, paid 0.01 USDC over x402. If it is slow, down, over the read ceiling or answers a route that was not offered, the rules decide. The trail records which one did and why. | `packages/agent/src/decide.ts` |
| Check the swap | A swap is refused with `SLIPPAGE_EXCEEDED` if its live quote is more than 0.5% under the pool price after the pool's fee. Nothing is reserved or spent. | `engine.ts` |
| Check the limits | Per payout and per day ceilings. Above the per payout ceiling it waits ten minutes for the creator's Stop. | `packages/core/src/policy.ts` |
| Pay | Direct: one HTS transfer. Swap: re-quote, re-check the ceilings, swap with a minimum out on chain, then transfer what arrived. Both transaction ids go on the receipt. | `apps/server/src/chain.ts` (`payDirect`, `paySwap`), `packages/hedera/src/saucerswap.ts` |
| File the receipt | Written to the Hedera topic before the run reports success. | `engine.ts` (`execute`) |

## Refused or failed

A refusal is the agent saying no: a bad signature, a stale result, a replay, a price above the ceiling, a swap outside slippage, a record that tries to give it instructions. Those go in the trail as `refused` and on the Agent screen.

A failure is our own plumbing: an endpoint down or answering an error, a wallet short of funds. Those go in the trail as `failed` and stay off the refusals list.

## What it can never do

Change the amount, change the recipient, call anything but the routes code offers, or act on text it read. Each of these has a test in `packages/agent/test` or `apps/server/test`.

## Read your own result from the receipt

A write can succeed while the node you ask next has not seen its block: minting a subname, the resolver step failed on a name that was already registered, the same thing that broke the first Uniswap balance read at the swap block. An agent acting without a person has to read what it did from the receipt, or retry against finality, rather than trust the next node it talks to (`scripts/ens-mint-timing.mjs`, `apps/server/src/guests.ts`).
