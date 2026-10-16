import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { prepareSchema, paySchema } from './schema.js';

const token = process.env.AGENT_PAY_TOKEN;
const base = new URL(process.env.AGENT_PAY_URL || 'http://127.0.0.1:4020');
if (!token) throw new Error('Set AGENT_PAY_TOKEN to the agent credential created by the owner');
if (base.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) throw new Error('Remote payment servers require HTTPS');
if (base.username || base.password || base.search || base.hash) throw new Error('Use a plain server URL');
const server = new McpServer({ name: 'agentic-pay', version: '0.1.0' });
async function call(path, body) {
  try {
    const response = await fetch(new URL(`/api/agent${path}`, base), { method: body ? 'POST' : 'GET', redirect: 'error', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(90000) });
    const result = await response.json();
    return { content: [{ type: 'text', text: JSON.stringify(result) }], ...(response.ok ? {} : { isError: true }) };
  } catch {
    return { isError: true, content: [{ type: 'text', text: 'Payment server unavailable or request timed out. For a pay_purchase retry, reuse the SAME purchaseId and idempotencyKey; never create a replacement charge without checking payment status.' }] };
  }
}
server.registerTool('get_budget', { description: 'Check the owner-issued grant, currency, decimals, remaining budget, mode, and revocation.' }, () => call('/budget'));
server.registerTool('list_merchants', { description: 'List the approved merchants and services available to this agent.' }, () => call('/merchants'));
server.registerTool('prepare_purchase', { description: 'Prepare an immutable CSV conversion quote. Does not pay. Amounts are integer strings in the currency returned by get_budget: 1000000 lamports = 0.001 SOL; 10000 = 0.01 USDC.', inputSchema: prepareSchema.shape }, args => call('/purchases', args));
server.registerTool('pay_purchase', { description: 'Pay a prepared service purchase or an exact owner-approved devnet SOL transfer within the owner grant. Money moves in solana mode. ALWAYS reuse the same purchaseId and idempotencyKey on retry. Unknown settlement retains budget; check status instead of purchasing again.', inputSchema: paySchema.shape }, args => call('/payments', args));
server.registerTool('get_payment_status', { description: 'Read a payment and attempt receipt recovery without sending another payment.', inputSchema: { paymentId: z.uuid() } }, args => call(`/payments/${args.paymentId}`));
server.registerTool('list_payments', { description: 'List only payments made under this agent credential.', inputSchema: { cursor: z.uuid().optional(), limit: z.number().int().min(1).max(100).default(20) } }, args => call(`/payments?${new URLSearchParams({ ...(args.cursor ? { cursor: args.cursor } : {}), limit: String(args.limit) })}`));
await server.connect(new StdioServerTransport());
