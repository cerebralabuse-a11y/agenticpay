# Agent payment service on Solana

## Capstone scope and implementation plan

Prepared for the project owner and capstone team | 8 October 2026 | Version 1

We will build a payment service that compatible AI agents can call to purchase a supported service using USDC on Solana. The owner authorizes an agent, funds a dedicated spending wallet, and sets limits. Payments within those rules happen automatically. Our system rejects requests outside the rules and links each successful payment to a merchant order and delivered result.

The first release consists of a backend service, a local MCP connector, an owner dashboard, and one controlled merchant endpoint. Development uses devnet. The final demonstration includes a deliberately small mainnet purchase, proving that real money moves and a real digital service is delivered.

### Confirmed requirements

- A working capstone with real payments, beyond a simulated ledger.
- Other agents can use the payment tool on behalf of their owners.
- Owners set budgets; routine in-budget payments are automatic.
- Solana is the only supported blockchain initially.
- Payment infrastructure is the core product. A custom chat app is unnecessary.

### Recommended first release decisions

Use USDC, approved merchants, one fixed-price digital service, and a dedicated limited-balance wallet operated through a backend signer. These are recommendations to finalize, rather than previously confirmed requirements. Use x402 V2 for the merchant payment exchange. Our original work is authorization, budget correctness, retry safety, recovery, and receipts. Solana documents the x402 client, merchant, and facilitator arrangement [1].

### Project outcome

An owner grants an agent 0.05 USDC total and a 0.02 USDC per-payment maximum. The agent purchases a 0.01 USDC service and receives its result. A retry does not pay again; an over-budget request fails before signing; revocation blocks new spending authorizations. The demonstration includes a matching mainnet transaction, merchant receipt, result, and ledger entry.

### Planning assumptions

The schedule below assumes eight weeks and approximately 15 to 20 team hours per week. Team size, deadline, hosting budget, and primary agent client remain open. The first technical milestone must prove wallet and x402 compatibility before substantial dashboard development.

<!-- pagebreak -->

## 01 Scope and purchase example

The problem is that an agent can discover a paid service but needs an authorized way to buy it without asking its owner to complete every checkout. Credentials alone do not establish what it may buy or how much it may spend.

### First merchant

Build a fixed-price CSV-to-JSON conversion endpoint. It accepts a small CSV and returns structured JSON, a row count, and a checksum. This is easy to validate and inexpensive to operate. It is a real delivered digital service, although the seller belongs to the capstone team.

The owner asks an existing agent: "Convert this CSV to JSON using the approved converter. Spend no more than 0.01 USDC." The agent prepares the purchase, sees the quote, pays through MCP within its grant, and receives the result and receipt. The server enforces the grant independently of the model's instructions.

| ID | Required capability | Evidence |
| --- | --- | --- |
| F1 | Owner login and wallet funding | Authenticated dashboard and confirmed deposit |
| F2 | Scoped agent grants | Owner, agent, policy, and expiry bound to a credential |
| F3 | Per-payment, daily, and lifetime limits | Rejections before signing |
| F4 | Supported x402 purchase | Matching chain transfer and service result |
| F5 | Safe concurrency and retries | No overspending or duplicate purchase |
| F6 | Payment recovery | Correct outcome after timeout or restart |
| F7 | Revocation and history | New authorizations stop; attempts are auditable |
| F8 | Two compatible client integrations | Both clients complete a devnet purchase |

### Outside the first release

A marketplace, custom chat app, swaps, other blockchains, escrow, arbitrary transaction signing, automatic top-ups, subscriptions, and payment channels are future extensions. Agents cannot withdraw funds or change permissions. Refunds require a merchant to return money and are recorded separately.

### Grocery ordering

Real grocery ordering also needs product search, inventory, a cart, delivery details, a checkout integration, and merchant fulfillment. Our payment tool covers payment, not those store operations. A genuine grocery demo requires a cooperating merchant that accepts the supported payment. A simulated grocery storefront must be labeled as simulated. Instacart's documented shopping-list API generates a shopping page that the user proceeds through to checkout [8].

<!-- pagebreak -->

## 02 Architecture and technology choices

Use one backend codebase, a durable PostgreSQL database, a local MCP connector, and a separate signing boundary. The dashboard is a small owner interface.

```text
Owner dashboard -> Payment service <- MCP connector <- Agent
                          |
                  PostgreSQL ledger
                          |
             Merchant quote and policy checks
                          |
                    Restricted signer
                          |
                 Signed merchant request
                          |
              Merchant -> Facilitator -> Solana
                          |
                Result and payment receipt
```

The service obtains the merchant's payment challenge, validates it, reserves budget, and requests a signature. It retries the purchase with the signed x402 payload. The merchant's facilitator verifies and settles payment. Our worker confirms the chain result and recovers a missing merchant response. Facilitators can be managed or self-operated [2].

| Component | Proposed choice | Purpose |
| --- | --- | --- |
| Dashboard | React, Vite, TypeScript | Owner budgets, agents, funding, and receipts |
| Backend | Node.js LTS, Express, Zod | Validated HTTP contracts and business logic |
| Database | PostgreSQL and Prisma migrations | Durable records and transactional reservations |
| Payment adapter | x402 V2 reference SDK and Solana packages | Protocol parsing and payment construction |
| MCP connector | Official TypeScript SDK, stdio transport | Existing local agent clients |
| Signer | Managed Solana signing adapter | Keys stay outside agents and application records |
| Recovery | Database jobs and a backend worker | Restarts, retries, and settlement checks |
| Tests | Vitest and integration tests | Policy, race conditions, and failure recovery |

Verify versions in week 1 and pin the tested dependencies. A polling worker can use database job leases; Redis and a separate queue service are unnecessary initially. The proposed managed signer is CDP, subject to eligibility and a signing compatibility test. Native Solana wallet support is documented [5], but compatibility with our exact x402 SDK must be demonstrated.

<!-- pagebreak -->

## 03 Wallet model and owner permissions

### Owner onboarding

The owner connects an external Solana wallet and signs a domain-bound login challenge. Verify its single-use nonce, domain, address, and expiry before creating an HttpOnly owner session. A login signature is not spending authority over that external wallet.

The owner creates and funds a separate spending wallet by explicitly signing a transfer. Confirm funding against the configured network and token mint. Never ask for the owner's seed phrase or import their primary key. Keep devnet and mainnet visibly separate.

### Custody and trust

The backend can request signatures for funds deposited in the spending wallet. It therefore has spending control over those funds. Do not describe this initial model as a fully owner-controlled non-custodial wallet. The agent gets a scoped service credential, never a wallet key or signer credential.

Enforce limits in the backend and add provider-side policies where the required Solana transactions are supported. A small manually funded wallet limits exposure to a compromise. It does not make backend daily limits impossible to bypass by someone with signer access. There are no automatic refills.

| Grant field | Meaning |
| --- | --- |
| agentId and walletId | Authorized agent and funded wallet |
| lifetimeLimitAtomic | Cumulative maximum for this grant |
| dailyLimitAtomic | Maximum authorized each UTC calendar day |
| perPaymentLimitAtomic | Maximum one purchase may cost |
| merchantIds | Explicit approved sellers |
| network and mint | Exact allowed environment and token |
| expiresAt and enabled | Expiry and revocation |
| policyVersion | Immutable rules used for an authorization |

Amounts use integer strings in USDC base units. One USDC is represented as 1,000,000 units; verify decimals from the configured mint. Use Circle's canonical mainnet and devnet mint addresses, not token names supplied by an agent [3].

### Stronger permissions later

Squads and Swig offer existing spending controls [6, 7]. Evaluate them after the standard-wallet purchase works. Their program-mediated transactions may not match the x402 exact scheme's expected transaction shape. If on-chain enforcement becomes mandatory, compatibility is a blocking milestone rather than a presumed upgrade.

<!-- pagebreak -->

## 04 MCP tools and HTTP contracts

Authenticate the caller and derive ownerId and agentId from its credential. Never trust a model-supplied identity. Administrative operations are owner-only.

| Tool | Inputs | Returns |
| --- | --- | --- |
| get_budget | None | Limits, reservations, available budget, expiry |
| prepare_purchase | merchantId, serviceId, typed input, maxAmountAtomic | Immutable quote and purchaseId |
| pay_purchase | purchaseId, idempotencyKey | Payment state, paymentId, result if available |
| get_payment_status | paymentId | Chain state, delivery state, receipt |
| list_payments | Cursor and bounded limit | Authorized agent's history |

maxAmountAtomic can only lower the owner's ceiling. Annotate read and write tools accurately. Do not expose a generic sign_transaction tool, permission changes, merchant enrollment, wallet withdrawal, or arbitrary pay-to addresses to agents.

### Application API

Use POST /v1/purchases/prepare, POST /v1/purchases/{id}/pay, GET /v1/budget, GET /v1/payments/{id}, and GET /v1/payments. Separate owner session routes manage grants, merchants, funding instructions, receipts, revocation, and withdrawal.

```json
{
  "purchaseId": "pur_example",
  "idempotencyKey": "convert-file-order-001"
}
```

```json
{
  "paymentId": "pay_example",
  "state": "settlement_pending",
  "amountAtomic": "10000",
  "asset": "USDC",
  "resultAvailable": false
}
```

These are our application contracts, not x402 wire messages. Parse x402 with the SDK. Derive recipient, amount, and token from a verified merchant requirement. Useful errors include BUDGET_EXCEEDED, GRANT_REVOKED, QUOTE_EXPIRED, UNSUPPORTED_PAYMENT, IDEMPOTENCY_CONFLICT, and SETTLEMENT_UNKNOWN.

### Connecting agents

The MVP stdio connector reads a scoped backend credential from its process environment and calls the HTTPS API. Store only its hash, show it once, and support expiry, rotation, and revocation. Redact credentials from logs and keep them out of prompts.

A remote hosted MCP endpoint is an extension requiring the applicable MCP authorization flow and token audience checks [4]. A custom bearer header is not universally compatible. "Any agent" means a supported client whose host permits the action and whose owner issued a grant.

<!-- pagebreak -->

## 05 Payment lifecycle and retry safety

### Prepare

Fetch a quote only from an enrolled HTTPS origin, approved route, and method. Bind the quote to the resource, input hash, amount, recipient, mint, network, expiry, and merchant purchase identifier. Reject changed or expired quotes; prepare a new one rather than silently accepting a higher price.

Accept only Solana x402 V2 exact initially. Check facilitator /supported and validate the complete supported transaction shape with conforming libraries [1, 2]. Reject wrong assets, unexpected recipients, unsupported instructions, and redirects to unapproved origins.

### Reserve

In a database transaction, lock the owner spending account and then the agent grant in a fixed order. Verify permissions, expiry, limits, and merchant. Insert the unique payment record and reserve the full amount against both owner and agent budgets. Commit before asking the signer.

Available budget is limit minus spent minus all active reservations. Multiple agents sharing a wallet also share the owner funding cap. A chain balance check alone does not prevent concurrent overspending. Use BigInt and exact database integers, never floating-point money math.

### Sign

A worker claims the payment. Under the grant lock it rechecks revocation and records signing authorization. That is the revocation boundary: revocation prevents later authorizations but cannot cancel an already authorized or submitted transfer. Preserve the policy version used for this operation.

Use a stable signer operation identifier. Persist the signed bytes, transaction signature, selected requirement, and blockhash expiry before external submission. If the signing request times out, retrieve the same provider operation or establish that nothing was produced before trying again. Do not blindly create a new signature request.

### Settle and deliver

Retry the merchant request using the saved signed payload. Check the successful chain transfer, amount, mint, destination, and required confirmation level. Track fulfillment separately. The demo merchant keeps the result under purchaseId so a lost response can be retrieved without another payment.

### Recover

Persist jobs alongside payment state changes. After a restart, inspect saved signatures and merchant state. Resubmit identical signed bytes only where supported. Create a replacement only after expiry and reliable evidence that the earlier attempt did not settle. Otherwise retain the reservation and report settlement_unknown.

An unsigned failed payment can release budget. A signed unknown payment cannot release it merely because an HTTP request timed out. Payment with missing delivery remains spent and requires merchant recovery.

Daily spending belongs to the UTC bucket in which authorization occurred, even when settlement happens later. Pending reservations stay in their original bucket; the lifetime grant cap also counts them. A refund is a verified separate incoming transfer and does not automatically replenish allowance in the MVP.

<!-- pagebreak -->

## 06 States and database design

Settlement and delivery are separate. A purchase can be paid while its result is unavailable.

| Payment state | Meaning | Budget treatment |
| --- | --- | --- |
| prepared | Quote only | No reservation |
| rejected | Rules failed | No reservation |
| reserved | Authorization committed | Hold amount |
| signing_pending | Signing underway or unresolved | Hold amount |
| signed | Signed payload stored | Hold amount |
| settlement_pending | Submitted; checking chain | Hold amount |
| settlement_unknown | Outcome uncertain | Hold amount |
| settled | Matching payment succeeded | Convert reservation to spent |
| failed | Definitive failure; no future valid settlement | Release amount |

Fulfillment states are pending, delivered, and recovery_required. State transitions must be validated and idempotent.

| Record | Important fields |
| --- | --- |
| owners and wallets | Identity, verified address, signer reference, environment |
| agent_grants | Credential hash, owner, agent, limits, expiry, policy version |
| merchants | Origin, routes, recipient, mint, network, facilitator |
| purchases | Immutable quote, input hash, resource, order identifier |
| payments and attempts | State, idempotency key, signed bytes, signature, expiry |
| budget_buckets and ledger | Owner or agent scope, period, reserve and spend entries |
| fulfillment and refunds | Result reference, checksum, receipt, refund signature |
| jobs and audit_events | Lease, retry time, event, actor, evidence, timestamp |

Enforce one payment per purchase and a unique agentId plus idempotencyKey. The same key with different input returns IDEMPOTENCY_CONFLICT. Enforce unique transaction-signature references per network. Repeated settlement cannot debit the ledger twice.

Use database jobs with leases and transactional claims. Persist reconciliation evidence and next retry times. Keep signed payloads private. Give results expiring download links, delete input files after a defined retention period, and preserve hashes and receipts rather than sensitive file contents indefinitely.

Audit events include credential issuance, policy changes, funding confirmation, authorization, signing, submission, settlement, delivery, rejection, revocation, and administrative recovery. Every payment records the agent, grant version, merchant, amount, and relevant timestamps.

<!-- pagebreak -->

## 07 Build sequence

### Step 1 Prove payment compatibility

Build a devnet prototype with a reference x402 client, one merchant, and a signer adapter. Verify supported scheme and network. Complete a purchase without exposing a private key to an agent. Save the signature, matching transfer, output, dependency versions, and compatibility note. A disposable devnet key may unblock experiments, but it is not the mainnet design.

### Step 2 Implement policy and persistence

Create domain types, input validation, migrations, integer money helpers, the pure policy evaluator, transactional reservations, and idempotency constraints. Test limits and concurrent requests before enabling signing. Exit when owner and agent totals cannot exceed their caps.

### Step 3 Implement authorization

Add wallet login challenges, owner sessions, scoped agent credentials, grant expiry, revocation, and immutable policy versions. Add funding verification. Exit when cross-owner access, replayed login signatures, revoked credentials, and agent administrative requests fail.

### Step 4 Implement the merchant

Build the converter, fixed-price x402 endpoint, bounded file schema, stable purchase identifier, and persistent result retrieval. Exit when unpaid calls receive a challenge and a paid order returns the expected JSON without duplicate charging.

### Step 5 Implement recovery

Add worker leases, signing authorization, durable signed payloads, merchant retry, chain verification, and receipt retrieval. Instrument any SDK automatic retry that might sign again. Exit when restart and timeout tests preserve the original payment and its budget.

### Step 6 Connect agents

Implement the five MCP tools and configuration instructions. Keep stdio logs on stderr. Test two available clients, such as Claude Code and Cursor, after verifying their current host permissions. Exit when both can buy on devnet and interpret an over-limit error.

### Step 7 Complete owner screens

Build wallet and funding, agent grants, approved merchants, purchase history, and settings. Show available, reserved, and spent balances separately. Owner withdrawal requires explicit action, a verified destination, and no unresolved active reservations; never expose it to agents.

### Step 8 Package and release

Add setup scripts, environment templates, runbooks, sample files, tests, and a demo script. Pass devnet release tests, then perform one small controlled mainnet purchase. Save transaction and delivered-result evidence.

<!-- pagebreak -->

## 08 Test plan and demonstration

Unit tests verify money math, policy decisions, and state transitions. PostgreSQL integration tests verify locks and uniqueness. Adapter tests verify merchant and signer behavior. Devnet tests exercise the complete chain flow and interruptions.

| Scenario | Required outcome |
| --- | --- |
| In-budget purchase | One transfer, correct result, correct ledger |
| Per-payment, daily, or lifetime cap exceeded | Reject before signing |
| Parallel requests at budget boundary | Owner and agent caps hold |
| Purchase retried with same or different key | Return original payment; no second authorization |
| Key reused for different purchase | Reject conflict |
| Wrong recipient, token, network, or input | Reject before signing |
| Expired quote or grant | Reject without silently replacing quote |
| Revocation racing with worker | Respect signing authorization boundary |
| Restart after signing or submission | Reconcile original attempt |
| Unknown chain outcome | Keep reservation |
| Settled payment with missing result | Preserve spent amount; recover delivery |
| Cross-owner access | Reject reads and writes |
| Merchant URL targets private infrastructure | Reject fetch |
| Devnet proof supplied in mainnet mode | Reject environment mismatch |

Assertions should check signer invocation count, unique chain settlements where feasible, ledger totals, and merchant delivery count. Repeat concurrency tests with one agent and two agents sharing a wallet. Test crashes before signing, after signing, after submission, and after settlement before receipt storage.

### Evaluation targets

All safety scenarios must pass. Run at least 20 devnet end-to-end purchases and report observed success rate and latency, including failures. Target a local policy decision under 250 ms, measured separately from wallet, merchant, and network time. Do not promise a chain confirmation time from vendor marketing.

### Presentation sequence

Show owner setup and funding; one real mainnet purchase; its transaction and purchased output; updated budget; duplicate retry; over-limit rejection; and revocation. Show restart recovery on devnet. If live network conditions prevent a repeat, use recorded successful mainnet evidence and label it recorded.

A fake token or devnet transfer must never be presented as real money. A mainnet transfer without merchant delivery proves settlement only, not the completed purchase.

<!-- pagebreak -->

## 09 Schedule and repository

This suggested eight-week schedule represents approximately 120 to 160 team hours. Adjust it to the actual deadline after the compatibility milestone.

| Week | Work | Completion gate |
| --- | --- | --- |
| 1 | x402 merchant and signer prototype | One reproducible devnet purchase |
| 2 | Schema, policy, reservation ledger | Limit and concurrency tests pass |
| 3 | Owner login, grants, funding, revocation | Privileges remain separate |
| 4 | Worker, retries, reconciliation | Crash recovery does not double-pay |
| 5 | MCP connector and two clients | Both complete devnet purchases |
| 6 | Dashboard, receipts, privacy | Owner can operate the full flow |
| 7 | Deployment, full tests, mainnet pilot | Real payment and delivery evidence |
| 8 | Evaluation, report, presentation, buffer | Reproducible setup and reliable demo |

```text
apps/
  api/              HTTP routes and recovery worker
  dashboard/        Owner interface
  merchant-demo/    Converter and result store
packages/
  domain/           Policy, money, state transitions
  payments/         x402 and signer adapters
  mcp/              Local connector
  contracts/        Shared schemas
database/migrations/
tests/integration/
tests/e2e/
docs/runbooks/
docs/demo/
```

For a solo developer, follow the milestone order. With two developers, divide backend payments and recovery from owner UI, merchant, and client integration; both review the wallet boundary and race tests.

If the deadline is short, keep one merchant, one service, stdio, and a minimal dashboard. Preserve lifetime and per-payment limits, duplicate prevention, revocation, and reconciliation. Daily budgeting can be deferred with a documented scope change. Do not cut secret protection or recovery to make a misleading real-payment demo.

The first coding session should end with a signer compatibility decision and a saved devnet purchase, rather than a partially styled dashboard.

<!-- pagebreak -->

## 10 Deployment security and mainnet release

### Development and deployment

Provide .env.example without secrets. Validate database, environment, mint, RPC, merchant, facilitator, and signer configuration at startup. Default development to devnet. CI runs lint, type checks, policy tests, and database integration tests. Mainnet tests are manual and never run from pull requests.

Deploy API and worker with HTTPS and private database access. Use a secrets manager, secure session cookies, restricted CORS, rate limits, and file-size limits. Back up the ledger and test a restore. A remote MCP endpoint is not needed for the MVP.

### Security controls

Agent text, merchant metadata, and uploaded files are untrusted. Merchant instructions cannot alter owner policy. Restrict server fetches to enrolled origins and routes; block loopback, private, and link-local addresses, validate DNS and redirects, and reinforce with network egress restrictions. A localhost merchant is allowed only in a separate devnet development mode.

Deny arbitrary signing, swaps, and approvals. Keep credentials and signed payloads out of logs. Enforce per-owner access and a purchase frequency cap to contain tiny-payment loops. Show unknown settlement clearly rather than freeing funds prematurely.

### Fee handling

Budget purchase amounts in USDC. Sponsored network fees do not eliminate provider charges or token-account setup costs. Establish the fee payer and pricing during the prototype [2]. If our service pays SOL fees, cap that fee payer separately; the USDC budget does not bound its SOL spending.

### Mainnet conditions

- Safety, concurrency, retry, authentication, and recovery tests pass.
- A managed signing path works without raw keys in agent configuration.
- Mainnet mint, merchant recipient, and facilitator support are verified.
- The owner explicitly funds an isolated small wallet and sets a low grant.
- Revocation, owner withdrawal, ledger backup, and recovery are tested.
- Merchant results can be retrieved after a lost response.
- No automatic top-ups or agent administrative capabilities are enabled.

Revocation blocks new authorizations, not a transfer already authorized or submitted. Unknown outcomes keep reservations. Owner withdrawal waits for unresolved payments to settle or definitively fail.

These are engineering conditions for a controlled capstone pilot, not commercial or legal approval. Public access and provider eligibility require separate assessment. ChatGPT is not a required execution host: its current plugin guidelines prohibit crypto-transfer execution [9]. Each chosen client must independently permit the operation.

<!-- pagebreak -->

## 11 Contribution risks and definition of done

Our contribution is a usable and testable system for delegated agent spending. We reuse x402, Solana, and signing infrastructure; we do not claim to invent agent payments. Compare with pay.sh and checkout402 using their documentation [10, 11], labeling their features as documented rather than independently tested.

The report should include requirements, architecture, policy rules, data model, threat model, implementation decisions, tests, real measurements, failures, and evidence. Explain the distinction between backend-enforced budgets and on-chain enforcement.

| Risk | Response |
| --- | --- |
| Signer cannot produce supported x402 payload | Prove compatibility in week 1 |
| Provider access unavailable | Continue devnet; resolve signer before mainnet |
| SDK retries sign new payments | Instrument signer and control attempt lifecycle |
| Chain and database disagree after crash | Durable attempts and conservative reconciliation |
| Seller receives money but result is missing | Separate fulfillment state and retrieval path |
| Agent follows malicious instructions | Strict grants and merchant validation |
| Scope expands into logistics or marketplace | Finish one digital-service purchase first |
| Outage during presentation | Recorded mainnet evidence and devnet recovery demo |

### Decisions to finalize

Confirm USDC, merchant allowlisting, managed signer, facilitator, primary client, hosting, retention, and fee payer. Confirm deadline and available workload. Decide whether stronger on-chain permissions are a graded requirement or an extension. These choices do not prevent starting the compatibility prototype.

### Costs to track

Track API and worker hosting, PostgreSQL, RPC usage, signer fees, facilitator charges, agent model costs, small wallet funding, and separately paid SOL fees. Obtain current quotes before committing to providers. Devnet test tokens have no financial value; mainnet USDC does [3].

### Definition of done

The repository, setup instructions, dashboard, connector, merchant, and worker operate together. The safety test matrix passes. Two compatible clients are demonstrated. At least one small mainnet purchase has both matching settlement and delivered-result evidence. The team can explain budgets, custody, retries, revocation, and limitations.

If mainnet access is unavailable, deliver the devnet system accurately and leave the real-money requirement explicitly outstanding. Future milestones may add hosted MCP OAuth, on-chain wallet limits, additional stores, or grocery ordering with a cooperating merchant.

<!-- pagebreak -->

## 12 References and glossary

Sources checked on 8 October 2026. Recheck provider features, SDK APIs, host permissions, and supported schemes at implementation and release. This plan specifies proposed engineering work; documentation review does not establish that the integrations have already been tested.

### Primary references

1. Solana x402 V2 guide: protocol roles, payments, and verification. https://solana.com/docs/payments/agentic-payments/x402
2. Solana facilitator guide: scheme support and settlement choices. https://solana.com/docs/tools/x402-facilitator
3. Circle USDC addresses: canonical mainnet and devnet mints. https://developers.circle.com/stablecoins/usdc-contract-addresses
4. MCP authorization specification: protected remote MCP services. Use the revision supported by the chosen clients. https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization
5. Coinbase wallet documentation: native Solana wallet management. https://docs.cdp.coinbase.com/wallets/using-wallets/create-and-manage-wallets
6. Squads spending limits: token, period, and destination controls. https://docs.squads.so/main/navigating-your-squad/settings/spending-limits
7. Swig official MCP repository: wallet roles and permissions. https://github.com/anagrambuild/swig-ts/blob/main/packages/mcp-server/README.md
8. Instacart shopping lists: shopping page and checkout workflow. https://docs.instacart.com/developer_platform_api/guide/concepts/shopping_list/
9. OpenAI plugin guidelines: current crypto-transfer restrictions. https://developers.openai.com/plugins/plugin-guidelines
10. pay.sh setup: wallet and agent integration. https://pay.sh/docs/get-started/install
11. checkout402 budgets: documented MCP purchasing and limits. https://checkout402.com/docs/guides/spending-wallets/

### Terms

| Term | Meaning |
| --- | --- |
| MCP | Interface exposing tools to compatible AI clients |
| x402 | Protocol exchanging payment requirements and signed payments |
| Facilitator | Verifies payment payloads and submits settlement |
| Signer | Component authorized to create transaction signatures |
| Mint | Address identifying a token on Solana |
| Grant | Owner-issued permission for an agent to spend under rules |
| Reservation | Budget held for an unresolved authorized payment |
| Idempotency | Repeated requests return the same operation |
| Settlement | Expected on-chain transfer succeeded |
| Fulfillment | Merchant delivered the purchased result |

