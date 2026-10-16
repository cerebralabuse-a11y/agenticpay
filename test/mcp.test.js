import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixture } from './helpers.js';

test('actual MCP stdio client lists tools, buys a service, and receives its JSON result', async t => {
  const f = await fixture(t); const grant = f.grant();
  const client = new Client({ name: 'capstone-test-agent', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../src/mcp.js', import.meta.url))], env: { ...process.env, AGENT_PAY_URL: f.config.baseUrl, AGENT_PAY_TOKEN: grant.token }, stderr: 'pipe' });
  t.after(() => client.close());
  await client.connect(transport);
  const tools = await client.listTools();
  assert.deepEqual(tools.tools.map(t => t.name).sort(), ['get_budget', 'get_payment_status', 'list_merchants', 'list_payments', 'pay_purchase', 'prepare_purchase']);
  const prepared = await client.callTool({ name: 'prepare_purchase', arguments: { merchantId: 'csv-converter', serviceId: 'convert', csv: 'item,quantity\napples,2', maxAmountAtomic: '10000' } });
  assert.equal(prepared.isError, undefined);
  const purchaseId = JSON.parse(prepared.content[0].text).purchaseId;
  const args = { purchaseId, idempotencyKey: 'mcp-capstone-order' };
  const paid = await client.callTool({ name: 'pay_purchase', arguments: args });
  const payment = JSON.parse(paid.content[0].text);
  assert.equal(payment.state, 'settled'); assert.equal(payment.result.rows[0].item, 'apples');
  const retried = JSON.parse((await client.callTool({ name: 'pay_purchase', arguments: args })).content[0].text);
  assert.equal(retried.id, payment.id);
});
