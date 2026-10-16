import { randomUUID } from 'node:crypto';
import { AppError, hash, now, publicPayment } from './store.js';
import { prepareSchema, paySchema, ownerTransferSchema } from './schema.js';
import { address } from '@solana/kit';
import { nativeRequirement } from './native-sol.js';

export class PaymentService {
  constructor(store, adapter, config) { this.store = store; this.adapter = adapter; this.config = config; }
  async prepareOwnerTransfer(input) {
    const { requestId, grantId, recipient, amountAtomic } = ownerTransferSchema.parse(input);
    if (this.config.mode !== 'solana' || this.config.chain !== 'devnet' || this.config.currency !== 'SOL') throw new AppError('transfer_disabled', 'Owner-approved transfers require devnet SOL mode', 403);
    try { address(recipient); } catch { throw new AppError('invalid_recipient', 'Use a valid Solana wallet address'); }
    if (recipient === this.config.payerAddress) throw new AppError('invalid_recipient', 'Recipient must differ from the spending wallet');
    this.store.active(grantId);
    const csv = JSON.stringify({ purpose: 'Owner-approved devnet SOL transfer', recipient, amountAtomic });
    const existing = this.store.db.prepare('SELECT * FROM purchases WHERE id=?').get(requestId);
    if (existing && (existing.grant_id !== grantId || existing.csv !== csv)) throw new AppError('approval_conflict', 'This request is already bound to another transfer', 409);
    if (!existing) {
      const required = { x402Version: 2, resource: { url: 'urn:agentic-pay:owner-approved-sol-transfer', description: 'Owner-approved devnet SOL transfer', mimeType: 'application/json' }, accepts: [await nativeRequirement({ ...this.config, merchantAddress: recipient, price: amountAtomic }, requestId)] };
      this.store.active(grantId);
      this.store.db.prepare('INSERT INTO purchases VALUES(?,?,?,?,?,?,?,?)').run(requestId, grantId, csv, hash(csv), amountAtomic, JSON.stringify(required), now(), new Date(Date.now() + 120000).toISOString());
    }
    const purchase = this.store.purchase(requestId, grantId);
    return { purchaseId: requestId, recipient, amountAtomic, currency: 'SOL', decimals: 9, network: this.config.network, expiresAt: purchase.expires, simulation: false };
  }
  async prepare(grantId, input) {
    const { csv, maxAmountAtomic } = prepareSchema.parse(input);
    this.store.active(grantId);
    if (BigInt(maxAmountAtomic) < BigInt(this.config.price)) throw new AppError('price_exceeds_max', 'Merchant price exceeds your purchase maximum', 403);
    const id = randomUUID();
    const required = await this.adapter.prepare(id, csv);
    this.store.active(grantId);
    const expires = new Date(Date.now() + 120000).toISOString();
    this.store.db.prepare('INSERT INTO purchases VALUES(?,?,?,?,?,?,?,?)').run(id, grantId, csv, hash(csv), this.config.price, JSON.stringify(required), now(), expires);
    return { purchaseId: id, merchantId: 'csv-converter', serviceId: 'convert', amountAtomic: this.config.price, currency: this.config.currency || 'USDC', decimals: this.config.decimals || 6, network: this.config.network, recipient: this.config.merchantAddress, inputSha256: hash(csv), expiresAt: expires, simulation: this.config.mode === 'simulation' };
  }
  async pay(grantId, input) {
    const { purchaseId, idempotencyKey } = paySchema.parse(input);
    const { payment, fresh } = this.store.reserve(grantId, purchaseId, idempotencyKey);
    const purchase = this.store.purchase(purchaseId, grantId);
    if (!fresh && payment.state !== 'signed') return this.status(grantId, payment.id);
    let payload;
    if (fresh) {
      try {
        this.store.active(grantId);
        this.store.update(payment.id, 'signing');
        payload = await this.adapter.sign(purchase); // SDK constructs and signs; never broadcasts.
        this.store.active(grantId);
        this.store.update(payment.id, 'signed', { payload: JSON.stringify(payload) });
      } catch {
        this.store.update(payment.id, 'failed', { error: 'Signing failed before submission; no funds sent' });
        return publicPayment(this.store.payment(payment.id, grantId));
      }
    } else payload = JSON.parse(payment.payload);
    try { this.store.active(grantId); }
    catch {
      this.store.update(payment.id, 'failed', { error: 'Grant revoked before submission; no funds sent' });
      return publicPayment(this.store.payment(payment.id, grantId));
    }
    // Conditional claim prevents concurrent retries from submitting the same purchase twice.
    const claimed = this.store.db.prepare("UPDATE payments SET state='submitting',updated=? WHERE id=? AND state='signed'").run(now(), payment.id);
    if (!claimed.changes) return publicPayment(this.store.payment(payment.id, grantId));
    try {
      const { receipt, result } = await this.adapter.submit(purchase, payload);
      this.store.update(payment.id, 'settled', { receipt: JSON.stringify(receipt), result: result ? JSON.stringify(result) : null, error: null });
    } catch {
      this.store.update(payment.id, 'unknown', { error: 'Submission outcome unknown; budget retained, no automatic re-payment' });
    }
    return publicPayment(this.store.payment(payment.id, grantId));
  }
  async status(grantId, id) {
    let payment = this.store.payment(id, grantId);
    if (!payment) throw new AppError('not_found', 'Payment not found', 404);
    if (payment.state === 'unknown' || (payment.state === 'settled' && !payment.result)) {
      try {
        const recovered = await this.adapter.recover(this.store.purchase(payment.purchase_id, grantId), payment);
        if (recovered) this.store.update(id, 'settled', { receipt: JSON.stringify(recovered.receipt), result: JSON.stringify(recovered.result), error: null });
      } catch { /* Keep the reservation until positive settlement evidence exists. */ }
      payment = this.store.payment(id, grantId);
    }
    return publicPayment(payment);
  }
  list(grantId, cursor = '', limit = 20) {
    const rows = this.store.db.prepare('SELECT * FROM payments WHERE grant_id=? AND id>? ORDER BY id LIMIT ?').all(grantId, cursor, limit + 1);
    return { payments: rows.slice(0, limit).map(publicPayment), nextCursor: rows.length > limit ? rows[limit - 1].id : null };
  }
}
