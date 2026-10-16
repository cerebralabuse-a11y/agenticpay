# Agentic Pay

The configured local SOL demo has a verified on-chain purchase. See [the demo steps and receipt](docs/devnet-demo-verified.md).

A runnable capstone MVP: compatible agents purchase an approved digital service through MCP, within owner-issued USDC budgets on Solana. An owner console issues agent credentials, sets limits, revokes access, and displays receipts. The first merchant converts CSV to JSON for 0.01 USDC.

## Run locally

Requires Node.js 24 or newer.

```powershell
npm.cmd install
npm.cmd start
```

Open **http://127.0.0.1:4020** and enter the owner token printed in your terminal. Create an agent grant and copy the generated MCP configuration. Replace its project-path placeholder with the absolute path to `src/mcp.js` (use `/` in JSON paths). The connector needs no OpenAI API key and works with MCP clients supporting local stdio tools. Compatibility and payment permissions depend on the host; do not assume ChatGPT permits cryptocurrency transfer tools.

The default is **simulation**: no tokens or real money move. Wallets and credentials are generated locally in the ignored `data/` directory. The spending key is AES-GCM encrypted; its encryption key is stored alongside it for local setup convenience. File access to that directory grants spending control. Do not commit, share, or expose it.

```powershell
npm.cmd run demo
npm.cmd test
```

The isolated demo proves service delivery, retry deduplication, and an over-budget rejection. It cleans up its own temporary database. Use `npm.cmd run wallet` to inspect the spending wallet's public address and on-chain balances.

## Connect an agent

Example for a desktop MCP client:

```json
{
  "mcpServers": {
    "agentic-pay": {
      "command": "node",
      "args": ["C:/absolute/path/agentic pay/src/mcp.js"],
      "env": {
        "AGENT_PAY_URL": "http://127.0.0.1:4020",
        "AGENT_PAY_TOKEN": "REPLACE_WITH_OWNER_ISSUED_AGENT_TOKEN"
      }
    }
  }
}
```

Use the agent token here, not the owner token. The server must be running. Ask the agent: “Convert `item,quantity\napples,2` to JSON using the approved CSV converter. Spend at most 0.01 USDC.”

Tools: `get_budget`, `list_merchants`, `prepare_purchase`, `pay_purchase`, `get_payment_status`, `list_payments`. The purchase maximum and all API amounts are positive **integer strings in atomic USDC**: `10000` = 0.01 USDC; `1000000` = 1 USDC. MCP tool descriptions tell agents to reuse purchase IDs and idempotency keys after a timeout.

## Enable real Solana transactions

### Native devnet SOL

To test using SOL without USDC, set `PAYMENT_MODE=solana`, `SOLANA_NETWORK=devnet`, `PAYMENT_CURRENCY=SOL`, `DATA_DIR=data-devnet-sol`, and `OWNER_BUDGET_ATOMIC=50000000` in `.env`. Start the server and fund its spending address with devnet SOL. The converter costs **0.001 SOL**, with an aggregate **0.05 SOL** transfer ceiling in this example. Transaction fees are additional and excluded from grant budgets. The receiving wallet does not need a token account.

This path uses a direct, signed System Program transfer with an order memo and the custom `sol-transfer` scheme, rather than the x402 SPL-token facilitator. The merchant verifies the entire transaction message and signature before submitting, delivers only after confirmed settlement, and recovers uncertain receipts by checking the original transaction signature without broadcasting again. SOL payments are restricted to devnet. Create a fresh grant when switching currencies; do not reuse a USDC ledger for SOL.

The configured local setup preserves the previous devnet wallet addresses and owner login while using a separate SOL ledger. Reload the dashboard and create a new SOL agent credential.

Stop the simulation server. Copy `.env.example` to `.env` and change:

```dotenv
PAYMENT_MODE=solana
SOLANA_NETWORK=devnet
DATA_DIR=data-devnet
OWNER_BUDGET_ATOMIC=1000000
```

1. Run `npm.cmd start`. A new dedicated spending wallet is generated; its address appears in the console and dashboard.
2. Fund it with **devnet USDC**, using mint `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`, and a little devnet SOL for token-account setup. Devnet tokens have no monetary value. USDC is not obtained by a SOL-only airdrop. Use a supported devnet USDC faucet or transfer from your own devnet wallet.
3. Set `MERCHANT_ADDRESS` to a receiving wallet with an **existing USDC token account on the selected network**. Alternatively, the service generates a separate merchant address: transfer a small amount of the correct USDC to it from an external wallet to create its token account first. The exact x402 transfer needs both token accounts to exist. No merchant private key is required for receiving.
4. Create a fresh agent grant and connect it. Purchase the conversion. A settled receipt includes a transaction signature linked to Solana Explorer.
5. If network calls fail, configure a working `SOLANA_RPC_URL` and `FACILITATOR_URL`. The merchant checks the facilitator's current supported schemes. The default PayAI facilitator must support x402 V2 exact payments on the chosen Solana network. Its availability, fees, and policies are external dependencies.

For a small **real-money mainnet pilot**, use a separate data directory, `SOLANA_NETWORK=mainnet`, `PAYMENT_MODE=solana`, and explicitly set `ALLOW_MAINNET=true`. Fund with genuine mainnet USDC, mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, plus a little SOL. Set a deliberately tiny `OWNER_BUDGET_ATOMIC`; the default merchant price is 0.01 USDC. Mainnet is disabled unless explicitly enabled. Never fund a capstone wallet with savings.

**Live settlement is not proven until a funded transaction succeeds.** Tests cover the local workflow and mocked network behavior; they do not prove facilitator availability or mainnet settlement.

The [official Solana x402 guide](https://solana.com/docs/payments/agentic-payments/x402) explains the protocol and the supported SDK integration. This implementation uses x402 V2 `PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE`, and `PAYMENT-RESPONSE` headers. The SDK constructs a partially signed Solana transaction; the merchant's facilitator verifies, completes signing, and settles it.

## Behavior and boundaries

- Owner bearer credentials are separate from hashed agent credentials. Agent endpoints scope every purchase and payment to its grant; agents cannot issue grants or access wallet keys.
- Every grant has total, per-payment, daily UTC limits, and expiry. An aggregate owner ceiling spans all grants. Budget ceilings are independent of actual wallet funding.
- SQLite `BEGIN IMMEDIATE` reserves money atomically before signing. Amounts use `BigInt`, with text storage. Pending reservations count toward total and daily limits, including reservations held over midnight.
- Quotes bind the input hash, mint, network, price, recipient, and order. The only merchant is explicitly approved. Agents cannot supply arbitrary URLs or transaction instructions.
- Direct devnet SOL transfers require a separate exact approval from the authenticated owner at `POST /api/owner/transfers`. The owner binds a request UUID, agent grant, recipient, and atomic amount. MCP `pay_purchase` pays that immutable approval within the grant and owner budgets; agents cannot create their own transfer approvals. Uncertain transfers recover the persisted transaction signature without resubmission.
- One payment per purchase and one purchase per agent idempotency key. Signed payloads are persisted before submission; a conditional state transition permits a single submitter. Revocation blocks unsent payments; it cannot cancel a transaction already submitted.
- If submission times out, budget stays reserved. Status checks recover an existing merchant receipt without paying again. Merchant orders also refuse repeated settlement attempts. A crash between chain settlement and saving the merchant receipt leaves an unresolved hold: this MVP requires investigation rather than automatically refunding the budget. There is no unsafe “clear hold” button.
- CSV conversion is validated before settlement; settlement and delivery are tracked separately. A confirmed payment with a missing result can recover its result from the merchant.
- The server binds to loopback and enforces a single process per data directory. MCP is local stdio. Owner authentication is a local bearer token, not SIWS. Remote OAuth, production custody, on-chain spending restrictions, refunds, merchant onboarding, and grocery fulfillment are future work.

The planning document in `docs/` describes the broader roadmap. This runnable first slice uses SQLite and a static browser dashboard to avoid infrastructure setup; it replaces the planned PostgreSQL/React stack for the capstone prototype. It is not production-ready financial infrastructure. Before public deployment, add external secret management, managed signing, an audited authorization boundary, reliable chain reconciliation, remote identity/OAuth, and operational monitoring.

## Files

`src/store.js`: durable ledger and reservations. `src/service.js`: payment orchestration. `src/adapter.js`: x402 client. `src/merchant.js`: paid merchant and receipt storage. `src/app.js`: owner/agent APIs. `src/mcp.js`: stdio tools. `public/`: dashboard. `test/`: concurrency, authorization, retry/recovery, and real MCP transport tests.
