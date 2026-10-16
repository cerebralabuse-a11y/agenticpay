import test from 'node:test';
import assert from 'node:assert/strict';
import { createKeyPairSignerFromPrivateKeyBytes, getTransactionDecoder, getCompiledTransactionMessageDecoder } from '@solana/kit';
import { fixture } from './helpers.js';

test('Solana adapter signs a valid transfer and completes x402 through mocked RPC/facilitator', async t => {
  const signer = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(1));
  const merchant = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(2));
  const facilitator = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(3));
  const f = await fixture(t, { mode: 'solana', merchantAddress: merchant.address });
  f.adapter.signer = signer;
  f.config.facilitatorUrl = `${f.config.baseUrl}/facilitator`;
  f.config.rpc = `${f.config.baseUrl}/rpc`;
  let verified = 0, submitted = 0;
  const mint = Buffer.alloc(82); mint[44] = 6; mint[45] = 1;
  f.app.post('/rpc', (req, res) => {
    const { id, method } = req.body;
    assert.ok(['getAccountInfo', 'getLatestBlockhash'].includes(method), `Unexpected RPC method: ${method}`);
    const value = method === 'getAccountInfo' ? { data: [mint.toString('base64'), 'base64'], executable: false, lamports: 1000000, owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', rentEpoch: 0, space: 82 } : { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 12345 };
    res.json({ jsonrpc: '2.0', id, result: { context: { slot: 123 }, value } });
  });
  f.app.get('/facilitator/supported', (_req, res) => res.json({ kinds: [{ x402Version: 2, scheme: 'exact', network: f.config.network, extra: { feePayer: facilitator.address } }], extensions: [], signers: { [f.config.network]: [facilitator.address] } }));
  f.app.post('/facilitator/verify', async (req, res) => {
    const { paymentPayload, paymentRequirements } = req.body;
    assert.equal(paymentRequirements.amount, '10000');
    assert.equal(paymentRequirements.payTo, merchant.address);
    const tx = getTransactionDecoder().decode(Buffer.from(paymentPayload.payload.transaction, 'base64'));
    assert.ok(await crypto.subtle.verify('Ed25519', signer.keyPair.publicKey, tx.signatures[signer.address], tx.messageBytes));
    const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    assert.ok(compiled.staticAccounts.includes(f.config.asset));
    const transfer = compiled.instructions.find(ix => ix.data?.[0] === 12); // SPL TransferChecked
    assert.ok(transfer); assert.equal(Buffer.from(transfer.data).readBigUInt64LE(1), 10000n); assert.equal(transfer.data[9], 6);
    verified++; res.json({ isValid: true, payer: signer.address });
  });
  f.app.post('/facilitator/settle', (_req, res) => { submitted++; res.json({ success: true, network: f.config.network, transaction: 'mocked-network-transaction', payer: signer.address }); });
  const g = f.grant(); const purchase = await f.prepare(g.id);
  const payment = await f.service.pay(g.id, { purchaseId: purchase.purchaseId, idempotencyKey: 'mocked-solana-payment' });
  assert.equal(payment.state, 'settled', payment.error);
  assert.equal(payment.receipt.transaction, 'mocked-network-transaction');
  assert.equal(payment.result.rowCount, 2); assert.equal(verified, 1); assert.equal(submitted, 1);
  await f.service.pay(g.id, { purchaseId: purchase.purchaseId, idempotencyKey: 'mocked-solana-payment' });
  assert.equal(submitted, 1);
});
