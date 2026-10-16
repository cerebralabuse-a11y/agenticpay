# Agentic Pay — hackathon demo guide

**Target: 3 minutes.** Show an owner granting a tiny budget, an AI agent buying a CSV conversion, a Solana receipt, and a second purchase blocked by the budget.

## 1. Prepare before recording

Use Node.js 24+. In PowerShell:

```powershell
Set-Location 'C:\Users\ADMIN\OneDrive\Documents\ChatGPT\agentic pay'
npm.cmd install
npm.cmd start
```

Keep this terminal running. Open **http://127.0.0.1:4020**. Paste the **owner token** from the startup log and click **Connect to console**.

**What runs:** one Node/Express server serves the website, owner and agent APIs, and demo merchant. SQLite is embedded. No separate frontend, database, or merchant server is needed. The MCP client starts a second Node process automatically.

### Current setup: a real devnet transaction

The existing `.env` selects:

```dotenv
PAYMENT_MODE=solana
SOLANA_NETWORK=devnet
PAYMENT_CURRENCY=SOL
DATA_DIR=data-devnet-sol
OWNER_BUDGET_ATOMIC=50000000
PORT=4020
```

- Converter price: **0.001 SOL**. Owner transfer ceiling: **0.05 SOL**.
- Click **Check balance**. Fund the displayed spending address with devnet SOL if needed; allow extra for transaction fees.
- A grant authorizes spending; it does not deposit funds.
- Devnet tokens have no monetary value. Only say the payment succeeded once the new receipt is confirmed.

### Create the agent

Click **Create agent** and enter:

| Field | Value |
| --- | --- |
| Agent name | Hackathon agent |
| Total budget | 0.001 |
| Per payment | 0.001 |
| Daily budget | 0.001 |
| Expires in (days) | 1 |

Click **Create agent credential**, then **Copy configuration**. Save it privately before closing: the token is shown once.

### Connect MCP

Use an MCP client that supports **local stdio tools** and permits payment tools. In its local MCP server configuration, add the copied JSON and replace the path placeholder:

```json
{
  "mcpServers": {
    "agentic-pay": {
      "command": "node",
      "args": ["C:/Users/ADMIN/OneDrive/Documents/ChatGPT/agentic pay/src/mcp.js"],
      "env": {
        "AGENT_PAY_URL": "http://127.0.0.1:4020",
        "AGENT_PAY_TOKEN": "PASTE_THE_NEW_AGENT_TOKEN_HERE"
      }
    }
  }
}
```

Reload/restart the client's MCP connection if required. If it uses a form, enter the same command, argument, and environment variables there. Exact menus depend on the client. Keep `npm.cmd start` running; do not manually launch `npm.cmd run mcp` as an HTTP server. This connector has no HTTP MCP URL and needs no OpenAI API key of its own.

Verify these six tools appear: `get_budget`, `list_merchants`, `prepare_purchase`, `pay_purchase`, `get_payment_status`, `list_payments`.

**Smoke-check prompt:** “Use Agentic Pay to check my budget and list approved merchants. Do not purchase anything yet.”

**Current caveat:** `list_merchants` hardcodes the currency label to USDC. For this SOL demo, use `get_budget` and the prepared quote for currency and decimals. `1000000` lamports = **0.001 SOL**.

## 2. Record: actions and exact narration

| Time | Show / do | Say |
| --- | --- | --- |
| 0:00–0:20 | Open the owner console. | “AI agents can do useful work, but paid services still need a checkout. Agentic Pay lets an owner authorize small purchases while keeping control of the budget.” |
| 0:20–0:45 | Show the spending wallet and grant limits. Recreate the grant on camera if desired; connect its new token off camera. | “I give this agent a 0.001 SOL budget, a per-payment limit, and an expiry. The server enforces these rules independently of what the AI says.” |
| 0:45–1:05 | Switch to the connected agent. Show its budget and approved merchant tools. | “MCP gives an existing agent access to payment tools. Its credential identifies one grant. Wallet keys stay in the backend.” |
| 1:05–1:40 | Paste the purchase prompt below. Show the quote, tool calls, and JSON result. Cut waiting time. | “The agent gets a fixed quote from our CSV merchant. The backend reserves the budget before signing. For this demo, the merchant verifies and submits a native SOL transfer on Solana devnet, then returns the converted data.” |
| 1:40–2:05 | Return to the website. Click **Refresh transactions**, expand **Delivered JSON**, then **View receipt**. | “The service is delivered, the payment appears as Confirmed, and the receipt opens the transaction in Solana Explorer. This is a devnet transaction using test tokens.” |
| 2:05–2:35 | Ask for a second distinct conversion using the second prompt. Show the rejection and unchanged spending. | “The agent has spent its entire allowance. A second purchase is blocked before signing. These limits are enforced by the payment service.” |
| 2:35–3:00 | Show **Revoke**; click it if useful. End on the dashboard. | “The owner can also revoke access. Reusing the same purchase and retry key avoids duplicate charges. Agentic Pay connects agent tools, spending controls, and payment receipts in one workflow.” |

### Purchase prompt — paste this

```text
Use the Agentic Pay MCP tools to buy one conversion from the approved CSV Converter.
First call get_budget and list_merchants. Use the currency from get_budget;
this demo uses SOL on devnet. Spend at most 0.001 SOL (1000000 lamports).
Prepare this CSV and pay the resulting purchase once:

item,quantity
apples,2
bread,1

Use idempotencyKey hackathon-demo-001. Return the delivered JSON,
payment ID, and receipt. If payment is uncertain, check its status;
reuse the same purchase ID and key rather than creating a new charge.
```

Expected data: `[{"item":"apples","quantity":"2"},{"item":"bread","quantity":"1"}]`. Values remain strings.

### Budget rejection prompt — paste this

```text
Attempt a second approved CSV conversion, with a new purchase ID and
idempotencyKey hackathon-demo-002. Maximum price: 1000000 lamports.
CSV:
item,quantity
oranges,3

Attempt payment even if the budget check shows no allowance remaining,
so we can demonstrate the backend rejection. Do not change the grant
or request more funds. Show the payment tool's error.
```

Expected: `budget_exceeded`. A prepared quote is not a charge. If the client refuses to attempt payment, show its refusal and use the simulation demo below to show the backend rejection.

## 3. Tiny technical explanations

Use these as captions or one-line narration inserts:

- **MCP:** agent → local stdio connector → authenticated payment API.
- **Budget safety:** SQLite reserves spending atomically, so simultaneous requests cannot overspend the allowance.
- **Precise amounts:** integer lamports and `BigInt` avoid floating-point rounding.
- **Quote safety:** the order binds the input, recipient, network, asset, and price.
- **Retry safety:** one payment per purchase; reuse the purchase ID and idempotency key.
- **Uncertain settlement:** budget stays reserved; status recovery checks the existing attempt without paying again.
- **Payment protocol:** merchant returns HTTP 402 and payment requirements; payment proof and receipt travel in headers. Native SOL uses this project's custom `sol-transfer` scheme. The USDC path uses x402's exact SPL-token scheme and a facilitator.

## 4. Rehearsal and fallback

Before recording, rehearse one devnet purchase with a separate grant. Then create a fresh one-payment grant for the video and connect its new token. Rehearsal spending still reduces the aggregate owner allowance.

Run the isolated simulation proof in another terminal:

```powershell
npm.cmd run demo
npm.cmd test
```

The demo prints service delivery, the same payment returned on retry, and an over-budget rejection. It uses a temporary ledger and **does not populate your dashboard**. All 15 tests and this simulation passed during preparation; network settlement tests use mocks and do not prove a fresh live devnet payment.

If devnet is unavailable, stop the server with Ctrl+C and launch a separate simulation ledger without editing `.env`:

```powershell
$env:PAYMENT_MODE='simulation'
$env:PAYMENT_CURRENCY='USDC'
$env:SOLANA_NETWORK='devnet'
$env:DATA_DIR='data-demo-simulation'
$env:OWNER_BUDGET_ATOMIC='1000000'
npm.cmd start
```

Log in with that server's owner token. Create a fresh grant with **0.01 USDC** for total, per-payment, and daily limits. Connect its new agent token. Change both prompts to **0.01 USDC / 10000 atomic units**. Say “simulated payment; no money moves,” and show the **Simulation** receipt instead of Explorer. Close this PowerShell session afterward to discard the overrides.

## 5. Recording checklist

- Have two windows ready: owner website and MCP agent. Open Explorer only for the receipt.
- Configure MCP before filming; show a redacted configuration briefly if needed.
- Hide the owner token, agent token, and local wallet files. Public wallet addresses and transaction signatures are fine to show.
- Cut installation, funding, and network waits; keep the grant, purchase, result, and rejection visible.
- If a payment is **Unconfirmed**, use **Recover receipt** or `get_payment_status`. Do not create a replacement payment.
- If port 4020 is occupied, stop the existing project server before starting another.
- Keep claims to the implemented MVP: static HTML/CSS/JS, Node/Express, SQLite, local MCP, one approved CSV merchant, and backend signing. React/PostgreSQL, arbitrary merchant payments, and production custody are roadmap items.

Code references: `src/server.js`, `src/app.js`, `src/mcp.js`, `src/store.js`, `src/service.js`, `src/adapter.js`, `src/merchant.js`, `src/native-sol.js`, and `public/app.js`.
