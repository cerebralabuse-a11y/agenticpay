// Owner-operated transfer: recipient and amount must be explicitly authorized by the owner.
// Uses the same ledger reservation, grant checks, and durable submission state as agent purchases.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { address, getTransactionDecoder } from '@solana/kit';
import { loadConfig } from '../src/config.js';
import { getWallet, balances } from '../src/wallet.js';
import { Store, hash, now } from '../src/store.js';
import { PaymentService } from '../src/service.js';
import { nativeRequirement, signNative, verifyNative, nativeReceipt } from '../src/native-sol.js';

const config = loadConfig();
if (config.mode !== 'solana' || config.chain !== 'devnet' || config.currency !== 'SOL') throw new Error('Devnet SOL only');
const [grantId, recipient, amountAtomic, requestId] = process.argv.slice(2);
if (!grantId || !recipient || !/^[1-9]\d{0,17}$/.test(amountAtomic || '') || !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId || '')) throw new Error('Usage: node --env-file=.env scripts/devnet-grant-transfer.js GRANT_ID RECIPIENT LAMPORTS UNIQUE_REQUEST_ID');
config.merchantAddress = address(recipient); config.price = amountAtomic;
const signer = await getWallet(config); config.payerAddress = signer.address;
if (recipient === signer.address) throw new Error('Recipient must differ from payer');
const store = new Store(resolve(config.dataDir, 'payments.sqlite'), config);
try {
  const path = resolve('output', `grant-transfer-${requestId}.json`);
  let record;
  if (existsSync(path)) {
    record = JSON.parse(readFileSync(path, 'utf8'));
    if (record.grantId !== grantId || record.recipient !== recipient || record.amountAtomic !== amountAtomic) throw new Error('Request ID is bound to a different transfer');
  } else {
    store.active(grantId);
    const balance = await balances(config, signer.address);
    if (BigInt(balance.solLamports) < BigInt(amountAtomic) + 10000n) throw new Error('Insufficient SOL for transfer and fee');
    const id = randomUUID();
    const required = { x402Version: 2, resource: { description: 'Owner-approved devnet wallet transfer' }, accepts: [await nativeRequirement(config, id)] };
    record = { grantId, recipient, amountAtomic, purchaseId: id, requestId, required, created: now(), expires: new Date(Date.now() + 120000).toISOString() };
    writeFileSync(path, JSON.stringify(record, null, 2), { flag: 'wx' });
  }
  const input = JSON.stringify({ recipient, amountAtomic });
  store.db.prepare('INSERT OR IGNORE INTO purchases VALUES(?,?,?,?,?,?,?,?)').run(record.purchaseId, grantId, input, hash(input), amountAtomic, JSON.stringify(record.required), record.created, record.expires);
  const result = { recipient, amountAtomic, currency: 'SOL', purpose: 'Owner-approved devnet wallet transfer' };
  const adapter = {
    sign: purchase => signNative(JSON.parse(purchase.required), signer),
    submit: async (purchase, payload) => {
      const tx = await verifyNative(config, payload, JSON.parse(purchase.required).accepts[0]);
      const receipt = await nativeReceipt(config, tx, true);
      if (!receipt) throw new Error('Settlement not confirmed');
      return { receipt, result };
    },
    recover: async purchase => {
      const payment = store.db.prepare('SELECT payload FROM payments WHERE purchase_id=?').get(purchase.id);
      if (!payment?.payload) return null;
      const payload = JSON.parse(payment.payload);
      await verifyNative(config, payload, JSON.parse(purchase.required).accepts[0]);
      const receipt = await nativeReceipt(config, getTransactionDecoder().decode(Buffer.from(payload.payload.transaction, 'base64')));
      return receipt ? { receipt, result } : null;
    },
  };
  const service = new PaymentService(store, adapter, config);
  const payment = await service.pay(grantId, { purchaseId: record.purchaseId, idempotencyKey: requestId });
  console.log(JSON.stringify({ payment, grant: store.safeGrant(store.grant(grantId)), ownerBudget: store.budget(), balance: await balances(config, signer.address) }, null, 2));
} finally { store.close(); }
