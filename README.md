# Veyra

Lucel proves a creator's views are real. Veyra decides how to pay them, executes it on Hedera on its own, and files a receipt anyone can check.

Live demo: **https://veyra.lucel.co**

Built at ETHGlobal Agentic Markets, 3 to 6 Dec 2026. Lucel is the existing product; Veyra is the part built during the event. The verification input is a signed fixture during the event.

- Spec: [docs/PRD.md](docs/PRD.md)
- How the agent decides: [docs/agent.md](docs/agent.md)
- The result endpoint: `apps/issuer` serves `https://lucel.co/api/veyra/v1/results/<campaign>?creator=<ens>`. It answers `402` with a USDC price on Hedera, settles the agent's payment itself, and returns the result from `fixtures/` signed by the key at `verifier.veyra.eth`. `pnpm --filter @veyra/issuer account` creates its testnet account.

MIT licensed.
