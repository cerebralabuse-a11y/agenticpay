import express from 'express';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { equalSecret, AppError, publicPayment } from './store.js';
import { grantSchema } from './schema.js';
import { balances } from './wallet.js';
import { mountMerchant } from './merchant.js';

export function createApp(store, service, config, walletAddress) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
    // Bearer authentication has no cookie fallback. Also reject cross-site dashboard calls.
    if (req.get('origin') && req.get('origin') !== config.baseUrl) return res.status(403).json({ error: 'origin_rejected', message: 'Open the dashboard using its displayed 127.0.0.1 address' });
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.get('/health', (_req, res) => res.json({ ok: true, mode: config.mode, chain: config.chain }));
  app.use('/api/owner', (req, res, next) => {
    if (!equalSecret(req.get('authorization'), `Bearer ${config.ownerToken}`)) return res.status(401).json({ error: 'unauthorized', message: 'Owner token required' });
    next();
  });
  app.get('/api/owner/state', (_req, res) => res.json({ mode: config.mode, chain: config.chain, currency: config.currency || 'USDC', decimals: config.decimals || 6, network: config.network, asset: config.asset, walletAddress, merchantAddress: config.merchantAddress, priceAtomic: config.price, ownerBudget: store.budget(), grants: store.db.prepare('SELECT * FROM grants ORDER BY created DESC').all().map(g => store.safeGrant(g)), payments: store.db.prepare('SELECT * FROM payments ORDER BY created DESC LIMIT 100').all().map(publicPayment) }));
  app.get('/api/owner/wallet/balance', async (_req, res) => {
    if (config.mode === 'simulation') return res.json({ simulation: true, usdcAtomic: null, solLamports: null });
    try { res.json(await balances(config, walletAddress)); }
    catch { throw new AppError('rpc_unavailable', 'Could not fetch wallet balances from Solana', 502); }
  });
  app.post('/api/owner/grants', (req, res) => res.status(201).json(store.createGrant(grantSchema.parse(req.body))));
  app.post('/api/owner/transfers', async (req, res) => res.status(201).json(await service.prepareOwnerTransfer(req.body)));
  app.post('/api/owner/grants/:id/revoke', (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const changed = store.db.prepare('UPDATE grants SET revoked=1 WHERE id=?').run(id);
    if (!changed.changes) throw new AppError('not_found', 'Grant not found', 404);
    res.json({ revoked: true });
  });
  app.post('/api/owner/payments/:id/reconcile', async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const payment = store.db.prepare('SELECT * FROM payments WHERE id=?').get(id);
    if (!payment) throw new AppError('not_found', 'Payment not found', 404);
    res.json(await service.status(payment.grant_id, id));
  });
  app.use('/api/agent', (req, _res, next) => {
    const auth = req.get('authorization') || '';
    req.grant = store.authenticate(auth.startsWith('Bearer ') ? auth.slice(7) : '');
    next();
  });
  app.get('/api/agent/budget', (req, res) => res.json({ grantId: req.grant.id, name: req.grant.name, revoked: Boolean(req.grant.revoked), expiresAt: req.grant.expires, mode: config.mode, currency: config.currency || 'USDC', decimals: config.decimals || 6, ...store.budget(req.grant.id) }));
  app.get('/api/agent/merchants', (req, res) => {
    store.active(req.grant.id);
    res.json({ merchants: [{ merchantId: 'csv-converter', name: 'CSV Converter', services: [{ serviceId: 'convert', description: 'Convert CSV to JSON, up to 1,000 rows / 16,000 characters', priceAtomic: config.price, currency: config.currency || 'USDC' }] }] });
  });
  app.post('/api/agent/purchases', async (req, res) => res.status(201).json(await service.prepare(req.grant.id, req.body)));
  app.post('/api/agent/payments', async (req, res) => res.json(await service.pay(req.grant.id, req.body)));
  app.get('/api/agent/payments/:id', async (req, res) => res.json(await service.status(req.grant.id, z.uuid().parse(req.params.id))));
  app.get('/api/agent/payments', (req, res) => {
    const query = z.object({ cursor: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(20) }).parse(req.query);
    res.json(service.list(req.grant.id, query.cursor, query.limit));
  });
  mountMerchant(app, store, config);
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
  app.use((error, _req, res, _next) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'invalid_input', message: error.issues.map(i => i.message).join('; ') });
    if (error instanceof AppError) return res.status(error.status).json({ error: error.code, message: error.message });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'input_too_large', message: 'Request exceeds 32 KB' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json', message: 'Invalid JSON' });
    console.error('Request failed:', error.message); // Never log bearer credentials or wallet material.
    res.status(500).json({ error: 'internal_error', message: 'Request failed; inspect server logs' });
  });
  return app;
}
