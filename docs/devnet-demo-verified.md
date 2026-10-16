# Verified devnet SOL demo

The local demo was verified on 10 October 2026 using the funded spending wallet. A purchase through the connected MCP tools transferred 0.001 devnet SOL, confirmed on-chain, and delivered two converted CSV rows. Repeating the purchase with the same idempotency key returned the same payment without charging again.

## Open and restart

Open http://127.0.0.1:4020. The owner login is preserved from the previous port-4021 demo. The current owner console is open and signed in in Codex.

If the server is stopped, run `npm.cmd start` from the project directory. The saved `.env` uses:

```dotenv
PAYMENT_MODE=solana
SOLANA_NETWORK=devnet
PAYMENT_CURRENCY=SOL
DATA_DIR=data-devnet-demo-sol
OWNER_BUDGET_ATOMIC=10000000
PORT=4020
```

The fresh ledger retains the credential used by the connected Codex MCP server. It has a new SOL grant with a 0.01 SOL total and daily allowance, a 0.001 SOL per-payment limit, and a seven-day expiry. The previous simulation ledgers are preserved in their original directories.

## Verified purchase

- Spending wallet: `8LaoV6ebZwHqu67BNZjpt4moy6F1e6AFhpLf333skNqt`.
- Merchant wallet: `GxMqf3QhVjbwotxnmZtv8tJoTwmqhf9TufQ1LoCufCK3`.
- Amount: 0.001 devnet SOL.
- Payment ID: `0242f2a7-7216-4877-abc7-01021d1fdb5b`.
- [Confirmed transaction](https://explorer.solana.com/tx/2zM78s3CgxJabPBgTZeaYyu9cuzwWPPHHNu7BGkHJs1m6ZC8s3N4vnqj5NKBrUighR3DNHqwJyS7hNuZihHaXqcQ?cluster=devnet).
- Spending wallet balance immediately afterward: 0.048995 SOL, including the network fee.
- Remaining agent allowance: 0.009 SOL; reserved: zero.

The wallet balance and spending allowance are separate. Deposits increase wallet funds; they do not change grant limits.

## Demo flow

1. Show the Solana Devnet badge, wallet funds, and agent limits in the owner console.
2. Ask the connected agent: "Convert `item,quantity\napples,2\nbread,1` to JSON using the approved CSV converter. Spend at most 0.001 devnet SOL."
3. Show the confirmed payment, its Explorer receipt, and the Delivered JSON in transaction history.
4. For a retry demonstration, use the same purchase ID and idempotency key. Do not create another purchase for a retry.

The available service is CSV conversion. For a direct devnet SOL transfer, the owner can create an exact, immutable approval through `POST /api/owner/transfers` with `requestId`, `grantId`, `recipient`, and `amountAtomic`. Only owner authentication can create this approval. The selected agent can then use MCP `pay_purchase` with the returned purchase ID. The usual budget, revocation, expiry, retry, and receipt-recovery rules apply. Agents cannot approve their own destinations or change the approved amount.

Validation: all 15 automated payment tests passed, including native SOL signing/verification, retry recovery, budget enforcement, and MCP stdio transport. The live devnet purchase also succeeded through the connected MCP tools.
