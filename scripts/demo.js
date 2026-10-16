import { fixture } from '../test/helpers.js';
const demo = await fixture();
try {
  const owner = demo.config.ownerToken;
  const created = await demo.request('/api/owner/grants', owner, { name: 'Demo agent', totalAtomic: '10000', perPaymentAtomic: '10000', dailyAtomic: '10000', expiresAt: new Date(Date.now() + 3600000).toISOString() });
  const token = created.data.token;
  const input = { merchantId: 'csv-converter', serviceId: 'convert', csv: 'item,quantity\napples,2\nbread,1', maxAmountAtomic: '10000' };
  const prepared = await demo.request('/api/agent/purchases', token, input);
  const charge = { purchaseId: prepared.data.purchaseId, idempotencyKey: 'demo-order-001' };
  const paid = await demo.request('/api/agent/payments', token, charge);
  const retry = await demo.request('/api/agent/payments', token, charge);
  const second = await demo.request('/api/agent/purchases', token, input);
  const rejected = await demo.request('/api/agent/payments', token, { purchaseId: second.data.purchaseId, idempotencyKey: 'demo-order-002' });
  if (paid.data.state !== 'settled' || paid.data.id !== retry.data.id || rejected.data.error !== 'budget_exceeded') throw new Error('Demo checks failed');
  console.log('SIMULATION DEMO — no real money moves');
  console.log('Purchase delivered:', JSON.stringify(paid.data.result.rows));
  console.log('Retry returned the same payment:', paid.data.id === retry.data.id);
  console.log('Second purchase blocked:', rejected.data.error);
  console.log('Spent:', (await demo.request('/api/agent/budget', token)).data.spentAtomic, 'atomic USDC (0.01)');
} finally { await demo.close(); }
