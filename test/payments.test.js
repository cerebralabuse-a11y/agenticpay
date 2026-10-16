import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';

test('full purchase delivers service; retry with another key cannot charge the same purchase twice', async t => {
  const f = await fixture(t); const g = f.grant(); const p = await f.prepare(g.id);
  const payment = await f.service.pay(g.id, { purchaseId: p.purchaseId, idempotencyKey: 'first-charge' });
  assert.equal(payment.state, 'settled'); assert.equal(payment.receipt.simulation, true);
  assert.deepEqual(payment.result.rows, [{ name: 'apples', qty: '2' }, { name: 'bread', qty: '1' }]);
  assert.equal(payment.result.inputSha256, p.inputSha256); assert.equal('payload' in payment, false);
  const retry = await f.service.pay(g.id, { purchaseId: p.purchaseId, idempotencyKey: 'another-key' });
  assert.equal(retry.id, payment.id); assert.equal(f.store.budget(g.id).spentAtomic, '10000');
  const p2 = await f.prepare(g.id);
  await assert.rejects(f.service.pay(g.id, { purchaseId: p2.purchaseId, idempotencyKey: 'first-charge' }), e => e.code === 'idempotency_conflict');
});

test('concurrent distinct purchases cannot overspend agent total', async t => {
  const f = await fixture(t); const g = f.grant({ totalAtomic: '10000', dailyAtomic: '10000', perPaymentAtomic: '10000' });
  const purchases = await Promise.all([f.prepare(g.id), f.prepare(g.id)]);
  const results = await Promise.allSettled(purchases.map((p, i) => f.service.pay(g.id, { purchaseId: p.purchaseId, idempotencyKey: `concurrent-${i}` })));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'budget_exceeded');
  assert.equal(f.store.budget(g.id).spentAtomic, '10000');
});

test('concurrent retries submit once and return one payment id', async t => {
  const f = await fixture(t); const g = f.grant(); const p = await f.prepare(g.id);
  let calls = 0; const submit = f.adapter.submit.bind(f.adapter);
  f.adapter.submit = async (...args) => { calls++; return submit(...args); };
  const results = await Promise.all(Array.from({ length: 8 }, () => f.service.pay(g.id, { purchaseId: p.purchaseId, idempotencyKey: 'same-key-for-all' })));
  assert.equal(new Set(results.map(r => r.id)).size, 1); assert.equal(calls, 1);
});

test('aggregate owner ceiling applies across separate grants', async t => {
  const f = await fixture(t, { ownerLimit: '10000' }); const a = f.grant(); const b = f.grant();
  const p1 = await f.prepare(a.id); const p2 = await f.prepare(b.id);
  await f.service.pay(a.id, { purchaseId: p1.purchaseId, idempotencyKey: 'owner-first' });
  await assert.rejects(f.service.pay(b.id, { purchaseId: p2.purchaseId, idempotencyKey: 'owner-second' }), e => e.code === 'budget_exceeded');
});

test('per-payment and daily caps reject before signing', async t => {
  const f = await fixture(t);
  const a = f.grant({ perPaymentAtomic: '9999' }); const pa = await f.prepare(a.id);
  await assert.rejects(f.service.pay(a.id, { purchaseId: pa.purchaseId, idempotencyKey: 'too-large' }), e => e.code === 'budget_exceeded');
  const b = f.grant({ dailyAtomic: '10000' }); const p1 = await f.prepare(b.id); const p2 = await f.prepare(b.id);
  await f.service.pay(b.id, { purchaseId: p1.purchaseId, idempotencyKey: 'daily-first' });
  await assert.rejects(f.service.pay(b.id, { purchaseId: p2.purchaseId, idempotencyKey: 'daily-second' }), e => e.code === 'budget_exceeded');
});

test('revocation and expired quotes block payment, including revocation during signing', async t => {
  const f = await fixture(t); const g = f.grant(); const p = await f.prepare(g.id);
  f.store.db.prepare('UPDATE purchases SET expires=? WHERE id=?').run('2000-01-01T00:00:00.000Z', p.purchaseId);
  await assert.rejects(f.service.pay(g.id, { purchaseId: p.purchaseId, idempotencyKey: 'expired-quote' }), e => e.code === 'quote_expired');
  const p2 = await f.prepare(g.id); const original = f.adapter.sign.bind(f.adapter);
  f.adapter.sign = async purchase => { const payload = await original(purchase); f.store.db.prepare('UPDATE grants SET revoked=1 WHERE id=?').run(g.id); return payload; };
  let submitted = false; f.adapter.submit = async () => { submitted = true; };
  const result = await f.service.pay(g.id, { purchaseId: p2.purchaseId, idempotencyKey: 'revoke-during-sign' });
  assert.equal(result.state, 'failed'); assert.equal(submitted, false); assert.equal(f.store.budget(g.id).reservedAtomic, '0');
  await assert.rejects(f.prepare(g.id), e => e.code === 'grant_inactive');
});

test('lost paid response retains budget then recovers merchant receipt without re-payment', async t => {
  const f = await fixture(t); const g = f.grant(); const p = await f.prepare(g.id);
  let submits = 0; const original = f.adapter.submit.bind(f.adapter);
  f.adapter.submit = async (...args) => { submits++; await original(...args); throw new Error('Connection lost after settlement'); };
  const result = await f.service.pay(g.id, { purchaseId: p.purchaseId, idempotencyKey: 'lost-response' });
  assert.equal(result.state, 'unknown'); assert.equal(f.store.budget(g.id).reservedAtomic, '10000');
  const recovered = await f.service.pay(g.id, { purchaseId: p.purchaseId, idempotencyKey: 'lost-response' });
  assert.equal(recovered.state, 'settled'); assert.equal(submits, 1);
  assert.equal(f.store.budget(g.id).reservedAtomic, '0'); assert.equal(f.store.budget(g.id).spentAtomic, '10000');
});

test('unknown outcomes survive restart and hold daily budget across midnight', async t => {
  const f = await fixture(t); const g = f.grant({ dailyAtomic: '10000' }); const p = await f.prepare(g.id);
  const reserved = f.store.reserve(g.id, p.purchaseId, 'restart-test').payment;
  f.store.update(reserved.id, 'submitting', { payload: '{}' });
  f.store.db.prepare('UPDATE payments SET budget_day=? WHERE id=?').run('2000-01-01', reserved.id);
  f.store.recover();
  assert.equal(f.store.payment(reserved.id, g.id).state, 'unknown');
  assert.equal(f.store.budget(g.id).dailyAvailableAtomic, '0');
  const p2 = await f.prepare(g.id);
  await assert.rejects(f.service.pay(g.id, { purchaseId: p2.purchaseId, idempotencyKey: 'after-midnight' }), e => e.code === 'budget_exceeded');
});

test('unsigned interrupted attempts release reservation; signed proofs remain durable', async t => {
  const f = await fixture(t); const g = f.grant(); const p1 = await f.prepare(g.id); const p2 = await f.prepare(g.id);
  const a = f.store.reserve(g.id, p1.purchaseId, 'unsigned-test').payment;
  const b = f.store.reserve(g.id, p2.purchaseId, 'signed-test').payment;
  f.store.update(a.id, 'signing'); f.store.update(b.id, 'signed', { payload: JSON.stringify(await f.adapter.sign(f.store.purchase(p2.purchaseId, g.id))) });
  f.store.recover(); assert.equal(f.store.payment(a.id, g.id).state, 'failed'); assert.equal(f.store.budget(g.id).reservedAtomic, '10000');
  const result = await f.service.pay(g.id, { purchaseId: p2.purchaseId, idempotencyKey: 'signed-test' });
  assert.equal(result.state, 'settled');
});

test('owner and agent authentication are separate; payment data is scoped to credential', async t => {
  const f = await fixture(t); const a = f.grant(); const b = f.grant(); const p = await f.prepare(a.id);
  assert.equal((await f.request('/api/owner/state', a.token)).status, 401);
  assert.equal((await f.request('/api/agent/budget', f.config.ownerToken)).status, 401);
  const buy = await f.request('/api/agent/payments', a.token, { purchaseId: p.purchaseId, idempotencyKey: 'api-payment' });
  assert.equal(buy.status, 200); assert.equal(buy.data.state, 'settled');
  assert.equal((await f.request(`/api/agent/payments/${buy.data.id}`, b.token)).status, 404);
  assert.equal((await f.request('/api/agent/payments', b.token)).data.payments.length, 0);
  const owner = await f.request('/api/owner/state', f.config.ownerToken);
  assert.equal('token_hash' in owner.data.grants[0], false); assert.equal('payload' in owner.data.payments[0], false);
  assert.equal((await f.request('/api/agent/purchases', a.token, { merchantId: 'http://evil.example', serviceId: 'convert', csv: 'x\n1', maxAmountAtomic: '10000' })).status, 400);
  assert.equal((await f.request('/api/agent/purchases', a.token, { merchantId: 'csv-converter', serviceId: 'convert', csv: 'x\n1', maxAmountAtomic: 10000 })).status, 400);
});

test('quote ceiling and malformed CSV fail without moving money', async t => {
  const f = await fixture(t); const g = f.grant();
  await assert.rejects(f.service.prepare(g.id, { merchantId: 'csv-converter', serviceId: 'convert', csv: 'x\n1', maxAmountAtomic: '9999' }), e => e.code === 'price_exceeds_max');
  await assert.rejects(f.service.prepare(g.id, { merchantId: 'csv-converter', serviceId: 'convert', csv: 'a,b\n1,2,3', maxAmountAtomic: '10000' }));
  assert.equal(f.store.budget(g.id).spentAtomic, '0');
});

test('expired credential cannot prepare a new purchase', async t => {
  const f = await fixture(t); const g = f.grant();
  f.store.db.prepare('UPDATE grants SET expires=? WHERE id=?').run('2000-01-01T00:00:00.000Z', g.id);
  await assert.rejects(f.prepare(g.id), e => e.code === 'grant_inactive');
});
