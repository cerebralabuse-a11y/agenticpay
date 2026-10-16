import { signNative, verifyNative, nativeReceipt } from './native-sol.js';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import { ExactSvmScheme } from '@x402/svm/exact/client';
import { simulationProof } from './merchant.js';
import { AppError } from './store.js';

export class PaymentAdapter {
  constructor(config, signer) { this.config = config; this.signer = signer; }
  transfer(purchase) {
    const required = JSON.parse(purchase.required);
    if (required.resource?.url !== 'urn:agentic-pay:owner-approved-sol-transfer') return null;
    const result = JSON.parse(purchase.csv), q = required.accepts[0];
    if (this.config.mode !== 'solana' || this.config.currency !== 'SOL' || this.config.chain !== 'devnet' || q.network !== this.config.network || q.extra.orderId !== purchase.id || q.amount !== purchase.amount || result.amountAtomic !== purchase.amount || result.recipient !== q.payTo) throw new Error('Transfer differs from owner approval');
    return { q, result, config: { ...this.config, price: purchase.amount, merchantAddress: result.recipient } };
  }
  async request(path, options = {}) {
    return fetch(`${this.config.baseUrl}${path}`, { ...options, redirect: 'error', signal: AbortSignal.timeout(35000), headers: { 'content-type': 'application/json', 'x-merchant-token': this.config.merchantToken, ...options.headers } });
  }
  async prepare(id, csv) {
    const response = await this.request('/merchant/orders', { method: 'POST', body: JSON.stringify({ id, csv }) });
    if (response.status === 400) throw new AppError('invalid_csv', 'CSV must have a header, consistent columns, and at most 1,000 rows');
    const header = response.headers.get('PAYMENT-REQUIRED');
    if (response.status !== 402 || !header || header.length > 12000) throw new AppError('merchant_unavailable', 'Merchant did not return an x402 quote', 502);
    const required = decodePaymentRequiredHeader(header);
    if (required.x402Version !== 2 || required.accepts?.length !== 1) throw new AppError('invalid_quote', 'Expected one x402 V2 quote', 502);
    const q = required.accepts[0];
    if (q.scheme !== (this.config.currency === 'SOL' ? 'sol-transfer' : 'exact') || q.network !== this.config.network || q.asset !== this.config.asset || q.payTo !== this.config.merchantAddress || q.amount !== this.config.price) throw new AppError('invalid_quote', 'Merchant quote violates the approved payment rules', 502);
    if (this.config.currency === 'SOL' && (q.extra?.payer !== this.signer.address || q.extra?.orderId !== id)) throw new AppError('invalid_quote', 'SOL quote has the wrong payer or order');
    return required;
  }
  async sign(purchase) {
    const required = JSON.parse(purchase.required);
    if (this.config.mode === 'simulation') return { x402Version: 2, resource: required.resource, accepted: required.accepts[0], payload: { proof: simulationProof(this.config, purchase.id, purchase.input_hash) } };
    if (this.config.currency === 'SOL') return signNative(required, this.signer);
    const client = new x402Client();
    client.register(this.config.network, new ExactSvmScheme(this.signer, { rpcUrl: this.config.rpc }));
    client.registerPolicy((_version, requirements) => requirements.filter(q => q.scheme === 'exact' && q.network === this.config.network && q.asset === this.config.asset && q.amount === purchase.amount && q.payTo === this.config.merchantAddress));
    return new x402HTTPClient(client).createPaymentPayload(required);
  }
  async submit(purchase, payload) {
    const transfer = this.transfer(purchase);
    if (transfer) {
      const tx = await verifyNative(transfer.config, payload, transfer.q);
      const receipt = await nativeReceipt(transfer.config, tx, true);
      if (!receipt?.success) throw new Error('Transfer not confirmed');
      return { receipt, result: transfer.result };
    }
    const response = await this.request(`/merchant/orders/${purchase.id}/pay`, { method: 'POST', headers: { 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(payload) }, body: '{}' });
    const header = response.headers.get('PAYMENT-RESPONSE');
    if (!header) throw new Error('No confirmed settlement receipt');
    const receipt = decodePaymentResponseHeader(header);
    if (!receipt.success || receipt.network !== this.config.network || !receipt.transaction) throw new Error('Settlement not confirmed');
    // Settlement and fulfillment are separate: retain a receipt even if delivery fails.
    let result = null;
    try { if (response.ok) result = await response.json(); } catch { /* Recover result from merchant status. */ }
    return { receipt, result };
  }
  async recover(purchase, payment) {
    const transfer = this.transfer(purchase);
    if (transfer) {
      if (!payment?.payload) return null;
      const tx = await verifyNative(transfer.config, JSON.parse(payment.payload), transfer.q);
      const receipt = await nativeReceipt(transfer.config, tx);
      return receipt ? { receipt, result: transfer.result } : null;
    }
    const response = await this.request(`/merchant/orders/${purchase.id}`);
    if (!response.ok) return null;
    const order = await response.json();
    return order.state === 'settled' && order.receipt?.success && order.receipt.network === this.config.network ? { receipt: order.receipt, result: order.result } : null;
  }
}
