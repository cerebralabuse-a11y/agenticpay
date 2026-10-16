import { nativeRequirement, verifyNative, nativeReceipt } from './native-sol.js';
import { createHmac, randomUUID } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { HTTPFacilitatorClient, x402ResourceServer } from '@x402/core/server';
import { ExactSvmScheme } from '@x402/svm/exact/server';
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { AppError, equalSecret, hash, now } from './store.js';

export function convert(csv) {
  let rows;
  try { rows = parse(csv, { columns: true, skip_empty_lines: true, bom: true, max_record_size: 16000 }); }
  catch { throw new AppError('invalid_csv', 'CSV must have a header and consistent columns'); }
  if (rows.length > 1000) throw new AppError('invalid_csv', 'Maximum 1,000 rows');
  return { rows, rowCount: rows.length, inputSha256: hash(csv) };
}
export function simulationProof(config, id, inputHash) {
  return createHmac('sha256', config.merchantToken).update(`${id}:${inputHash}`).digest('hex');
}

export function mountMerchant(app, store, config) {
  let resource;
  let initialization;
  async function getResource() {
    if (!resource) resource = new x402ResourceServer(new HTTPFacilitatorClient({ url: config.facilitatorUrl, timeoutMs: 20000 })).register(config.network, new ExactSvmScheme());
    if (!initialization) initialization = resource.initialize().catch(error => { initialization = null; throw error; });
    await initialization;
    return resource;
  }
  app.use('/merchant', (req, res, next) => {
    if (!equalSecret(req.get('x-merchant-token'), config.merchantToken)) return res.status(401).json({ error: 'unauthorized' });
    next();
  });
  app.post('/merchant/orders', async (req, res) => {
    const { id, csv } = req.body;
    if (typeof id !== 'string' || !/^[\da-f-]{36}$/.test(id) || typeof csv !== 'string' || csv.length > 16000) throw new AppError('invalid_input', 'Invalid merchant order');
    const result = convert(csv); // Validate fulfillment before asking for money.
    const existing = store.db.prepare('SELECT * FROM orders WHERE id=?').get(id);
    if (existing && existing.input_hash !== hash(csv)) throw new AppError('order_conflict', 'Order is bound to different input', 409);
    let required;
    if (existing) required = JSON.parse(existing.required);
    else {
      const resourceInfo = { url: `${config.baseUrl}/merchant/orders/${id}/pay`, description: 'CSV to JSON, up to 1,000 rows', mimeType: 'application/json' };
      if (config.currency === 'SOL') required = { x402Version: 2, resource: resourceInfo, accepts: [await nativeRequirement(config, id)] };
      else if (config.mode === 'solana') {
        const server = await getResource();
        const accepts = await server.buildPaymentRequirements({ scheme: 'exact', network: config.network, payTo: config.merchantAddress, price: { amount: config.price, asset: config.asset, extra: { decimals: 6 } }, maxTimeoutSeconds: 120 });
        required = await server.createPaymentRequiredResponse(accepts, resourceInfo);
      } else required = { x402Version: 2, resource: resourceInfo, accepts: [{ scheme: 'exact', network: config.network, asset: config.asset, amount: config.price, payTo: config.merchantAddress, maxTimeoutSeconds: 120, extra: { simulation: true } }] };
      store.db.prepare('INSERT INTO orders(id,input_hash,required,state,result,created) VALUES(?,?,?,?,?,?)').run(id, hash(csv), JSON.stringify(required), 'prepared', JSON.stringify(result), now());
    }
    res.set('PAYMENT-REQUIRED', encodePaymentRequiredHeader(required)).status(402).json({ message: 'Payment required', simulation: config.mode === 'simulation' });
  });
  app.get('/merchant/orders/:id', async (req, res) => {
    const order = store.db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id);
    if (!order) throw new AppError('not_found', 'Order not found', 404);
    if (config.currency === 'SOL' && ['unknown', 'submitting'].includes(order.state)) {
      const payment = store.db.prepare('SELECT payload FROM payments WHERE purchase_id=?').get(order.id);
      if (payment?.payload) {
        const tx = await verifyNative(config, JSON.parse(payment.payload), JSON.parse(order.required).accepts[0]);
        const receipt = await nativeReceipt(config, tx);
        if (receipt) { store.db.prepare("UPDATE orders SET state='settled',receipt=? WHERE id=?").run(JSON.stringify(receipt), order.id); order.state = 'settled'; order.receipt = JSON.stringify(receipt); }
      }
    }
    res.json({ state: order.state, receipt: order.receipt ? JSON.parse(order.receipt) : null, result: order.state === 'settled' ? JSON.parse(order.result) : null });
  });
  app.post('/merchant/orders/:id/pay', async (req, res) => {
    const order = store.db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id);
    if (!order) throw new AppError('not_found', 'Order not found', 404);
    const signature = req.get('PAYMENT-SIGNATURE');
    if (!signature) return res.set('PAYMENT-REQUIRED', encodePaymentRequiredHeader(JSON.parse(order.required))).status(402).json({ message: 'Payment required' });
    let payload;
    try { payload = decodePaymentSignatureHeader(signature); } catch { throw new AppError('invalid_payment', 'Malformed payment signature'); }
    const payloadHash = hash(JSON.stringify(payload));
    if (order.payload_hash && order.payload_hash !== payloadHash) throw new AppError('order_conflict', 'Order already has a different payment attempt', 409);
    if (order.state === 'settled') return res.set('PAYMENT-RESPONSE', encodePaymentResponseHeader(JSON.parse(order.receipt))).json(JSON.parse(order.result));
    if (['submitting', 'unknown'].includes(order.state)) throw new AppError('settlement_unknown', 'Existing attempt needs reconciliation; do not send another payment', 409);
    const required = JSON.parse(order.required);
    const requirement = required.accepts[0];
    if (payload.x402Version !== 2 || JSON.stringify(payload.accepted) !== JSON.stringify(requirement)) throw new AppError('invalid_payment', 'Payment differs from the immutable quote');
    const nativeTx = config.currency === 'SOL' ? await verifyNative(config, payload, requirement) : null;
    const server = config.mode === 'solana' && !nativeTx ? await getResource() : null;
    if (server) {
      const verified = await server.verifyPayment(payload, requirement);
      if (!verified.isValid) throw new AppError('invalid_payment', 'Facilitator rejected the payment', 402);
    } else if (!nativeTx && !equalSecret(payload.payload?.proof, simulationProof(config, order.id, order.input_hash))) throw new AppError('invalid_payment', 'Invalid simulation proof', 402);
    // Claim before contacting the facilitator. A lost response never causes re-settlement.
    const claimed = store.db.prepare("UPDATE orders SET state='submitting',payload_hash=? WHERE id=? AND state='prepared'").run(payloadHash, order.id);
    if (!claimed.changes) throw new AppError('order_busy', 'Order is already being processed', 409);
    try {
      const receipt = nativeTx ? await nativeReceipt(config, nativeTx, true) : server ? await server.settlePayment(payload, requirement) : { success: true, network: config.network, transaction: `simulation_${randomUUID()}`, payer: 'simulation', simulation: true };
      if (!receipt?.success || receipt.network !== config.network) throw new Error('Settlement not confirmed');
      store.db.prepare("UPDATE orders SET state='settled',receipt=? WHERE id=?").run(JSON.stringify(receipt), order.id);
      res.set('PAYMENT-RESPONSE', encodePaymentResponseHeader(receipt)).json(JSON.parse(order.result));
    } catch {
      store.db.prepare("UPDATE orders SET state='unknown' WHERE id=?").run(order.id);
      throw new AppError('settlement_unknown', 'Settlement could not be confirmed; budget must remain held', 502);
    }
  });
}
