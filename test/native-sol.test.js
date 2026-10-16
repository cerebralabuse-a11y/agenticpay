import test from 'node:test';
import assert from 'node:assert/strict';
import { createKeyPairSignerFromPrivateKeyBytes, getTransactionDecoder, getSignatureFromTransaction } from '@solana/kit';
import { fixture } from './helpers.js';
import { signNative, verifyNative } from '../src/native-sol.js';
import { randomUUID } from 'node:crypto';

test('native SOL verifies exact order, rejects tampering, and settles once', async t => {
  const signer = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(4));
  const merchant = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(5));
  const f = await fixture(t, { currency: 'SOL', decimals: 9, asset: 'native:SOL', mode: 'solana', payerAddress: signer.address, merchantAddress: merchant.address });
  f.adapter.signer = signer; f.config.rpc = f.config.baseUrl + '/rpc';
  let submitted = 0, confirmed = false;
  f.app.post('/rpc', (req, res) => {
    const { id, method, params } = req.body;
    let result;
    if (method === 'getLatestBlockhash') result = { context: { slot: 123 }, value: { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 12345 } };
    else if (method === 'sendTransaction') { submitted++; confirmed = true; result = getSignatureFromTransaction(getTransactionDecoder().decode(Buffer.from(params[0], 'base64'))); }
    else if (method === 'getSignatureStatuses') result = { context: { slot: 123 }, value: [confirmed ? { slot: 123, confirmations: 1, err: null, confirmationStatus: 'confirmed', status: { Ok: null } } : null] };
    else throw new Error('Unexpected RPC ' + method);
    res.json({ jsonrpc: '2.0', id, result });
  });
  const grant = f.grant(), purchase = await f.prepare(grant.id);
  const merchants = await f.request('/api/agent/merchants', grant.token);
  assert.equal(merchants.data.merchants[0].services[0].currency, 'SOL');
  const required = JSON.parse(f.store.purchase(purchase.purchaseId, grant.id).required);
  const payload = await signNative(required, signer);
  await verifyNative(f.config, payload, required.accepts[0]);
  await assert.rejects(verifyNative(f.config, payload, { ...required.accepts[0], extra: { ...required.accepts[0].extra, orderId: 'another-order' } }));
  await assert.rejects(verifyNative(f.config, payload, { ...required.accepts[0], amount: '1' }));
  const damaged = structuredClone(payload); const bytes = Buffer.from(damaged.payload.transaction, 'base64'); bytes[1] ^= 1; damaged.payload.transaction = bytes.toString('base64');
  await assert.rejects(verifyNative(f.config, damaged, required.accepts[0]));
  const payment = await f.service.pay(grant.id, { purchaseId: purchase.purchaseId, idempotencyKey: 'native-test' });
  assert.equal(payment.state, 'settled', payment.error); assert.equal(payment.result.rowCount, 2); assert.equal(submitted, 1);
  await f.service.pay(grant.id, { purchaseId: purchase.purchaseId, idempotencyKey: 'native-test' });
  assert.equal(submitted, 1);
  // A lost receipt is recovered from the original signed transaction without broadcasting again.
  f.store.db.prepare("UPDATE orders SET state='unknown',receipt=NULL WHERE id=?").run(purchase.purchaseId);
  f.store.update(payment.id, 'unknown', { receipt: null, result: null });
  assert.equal((await f.service.status(grant.id, payment.id)).state, 'settled');
  assert.equal(submitted, 1);
});

test('owner approves an exact SOL transfer; agent cannot approve, overspend, duplicate, or change its destination', async t => {
  const signer = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(6));
  const recipient = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(7));
  const f = await fixture(t, { currency: 'SOL', decimals: 9, asset: 'native:SOL', mode: 'solana', payerAddress: signer.address });
  f.adapter.signer = signer; f.config.rpc = f.config.baseUrl + '/rpc';
  let submitted = 0, confirmed = false, signature;
  f.app.post('/rpc', (req, res) => {
    const { id, method, params } = req.body;
    let result;
    if (method === 'getLatestBlockhash') result = { context: { slot: 123 }, value: { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 12345 } };
    else if (method === 'sendTransaction') { submitted++; confirmed = true; signature = getSignatureFromTransaction(getTransactionDecoder().decode(Buffer.from(params[0], 'base64'))); result = signature; }
    else if (method === 'getSignatureStatuses') result = { context: { slot: 123 }, value: [confirmed ? { slot: 123, confirmations: 1, err: null, confirmationStatus: 'confirmed', status: { Ok: null } } : null] };
    else throw new Error('Unexpected RPC ' + method);
    res.json({ jsonrpc: '2.0', id, result });
  });
  const grant = f.grant();
  const approval = { requestId: randomUUID(), grantId: grant.id, recipient: recipient.address, amountAtomic: '10000' };
  assert.equal((await f.request('/api/owner/transfers', grant.token, approval)).status, 401);
  assert.equal((await fetch(f.config.baseUrl + '/api/agent/transfers', { method: 'POST', headers: { authorization: 'Bearer ' + grant.token, 'content-type': 'application/json' }, body: JSON.stringify(approval) })).status, 404);
  const prepared = await f.request('/api/owner/transfers', f.config.ownerToken, approval);
  assert.equal(prepared.status, 201);
  assert.equal((await f.request('/api/owner/transfers', f.config.ownerToken, approval)).data.purchaseId, prepared.data.purchaseId);
  assert.equal((await f.request('/api/owner/transfers', f.config.ownerToken, { ...approval, recipient: signer.address })).status, 400);
  assert.equal((await f.request('/api/owner/transfers', f.config.ownerToken, { ...approval, recipient: f.config.merchantAddress })).status, 409);
  const purchase = f.store.purchase(prepared.data.purchaseId, grant.id);
  const changed = { ...purchase, csv: JSON.stringify({ recipient: signer.address, amountAtomic: '10000' }) };
  assert.throws(() => f.adapter.transfer(changed), /owner approval/);
  const charge = { purchaseId: purchase.id, idempotencyKey: 'owner-transfer-test' };
  const paid = await f.service.pay(grant.id, charge);
  assert.equal(paid.state, 'settled', paid.error);
  assert.equal(paid.receipt.transaction, signature);
  assert.equal(paid.result.recipient, recipient.address);
  assert.equal(paid.result.amountAtomic, '10000');
  assert.equal(submitted, 1);
  assert.equal((await f.service.pay(grant.id, { ...charge, idempotencyKey: 'owner-transfer-retry' })).id, paid.id);
  f.store.update(paid.id, 'unknown', { receipt: null, result: null });
  assert.equal((await f.service.status(grant.id, paid.id)).state, 'settled');
  assert.equal(submitted, 1);
  const tooLarge = await f.service.prepareOwnerTransfer({ ...approval, requestId: randomUUID(), amountAtomic: '20001' });
  await assert.rejects(f.service.pay(grant.id, { purchaseId: tooLarge.purchaseId, idempotencyKey: 'transfer-over-budget' }), error => error.code === 'budget_exceeded');
  assert.equal(submitted, 1);
  f.config.chain = 'mainnet';
  await assert.rejects(f.service.prepareOwnerTransfer({ ...approval, requestId: randomUUID() }), error => error.code === 'transfer_disabled');
});
