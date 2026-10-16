import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export class AppError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
export const hash = value => createHash('sha256').update(value).digest('hex');
export function equalSecret(a, b) {
  const left = Buffer.from(a || ''); const right = Buffer.from(b || '');
  return left.length === right.length && timingSafeEqual(left, right);
}
export const now = () => new Date().toISOString();
export const day = () => now().slice(0, 10);
const holding = new Set(['reserved', 'signing', 'signed', 'submitting', 'unknown']);
export function publicPayment(row) {
  if (!row) return null;
  const { payload, idempotency_key, ...safe } = row;
  return { ...safe, result: row.result ? JSON.parse(row.result) : null, receipt: row.receipt ? JSON.parse(row.receipt) : null };
}

export class Store {
  constructor(path, config) {
    this.config = config;
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, total TEXT NOT NULL, per_payment TEXT NOT NULL, daily TEXT NOT NULL, expires TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS purchases(id TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES grants(id), csv TEXT NOT NULL, input_hash TEXT NOT NULL, amount TEXT NOT NULL, required TEXT NOT NULL, created TEXT NOT NULL, expires TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY, purchase_id TEXT NOT NULL UNIQUE REFERENCES purchases(id), grant_id TEXT NOT NULL REFERENCES grants(id), idempotency_key TEXT NOT NULL, amount TEXT NOT NULL, state TEXT NOT NULL, budget_day TEXT NOT NULL, payload TEXT, receipt TEXT, result TEXT, error TEXT, created TEXT NOT NULL, updated TEXT NOT NULL, UNIQUE(grant_id,idempotency_key));
      CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, input_hash TEXT NOT NULL, required TEXT NOT NULL, state TEXT NOT NULL, payload_hash TEXT, receipt TEXT, result TEXT, created TEXT NOT NULL);
    `);
    const context = JSON.stringify({ mode: config.mode, network: config.network, asset: config.asset });
    const previous = this.db.prepare('SELECT value FROM settings WHERE key=?').get('context');
    if (previous && previous.value !== context) { this.db.close(); throw new Error('Use a separate DATA_DIR for a different payment mode or network'); }
    this.db.prepare('INSERT OR IGNORE INTO settings VALUES (?,?)').run('context', context);
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  grant(id) { return this.db.prepare('SELECT * FROM grants WHERE id=?').get(id); }
  authenticate(token) {
    const grant = this.db.prepare('SELECT * FROM grants WHERE token_hash=?').get(hash(token || ''));
    if (!grant) throw new AppError('unauthorized', 'Invalid agent credential', 401);
    return grant;
  }
  active(id) {
    const grant = this.grant(id);
    if (!grant || grant.revoked || grant.expires <= now()) throw new AppError('grant_inactive', 'Agent grant is revoked or expired', 403);
    return grant;
  }
  createGrant({ name, totalAtomic, perPaymentAtomic, dailyAtomic, expiresAt }) {
    const id = randomUUID(); const token = `ap_${randomBytes(32).toString('hex')}`;
    this.db.prepare('INSERT INTO grants(id,name,token_hash,total,per_payment,daily,expires,created) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, name, hash(token), totalAtomic, perPaymentAtomic, dailyAtomic, expiresAt, now());
    return { ...this.safeGrant(this.grant(id)), token };
  }
  safeGrant(grant) { const { token_hash, ...safe } = grant; return { ...safe, budget: this.budget(grant.id) }; }
  budget(grantId) {
    const rows = grantId ? this.db.prepare('SELECT * FROM payments WHERE grant_id=?').all(grantId) : this.db.prepare('SELECT * FROM payments').all();
    let spent = 0n, reserved = 0n, today = 0n;
    for (const p of rows) {
      if (p.state === 'settled') { spent += BigInt(p.amount); if (p.budget_day === day()) today += BigInt(p.amount); }
      if (holding.has(p.state)) reserved += BigInt(p.amount);
    }
    const grant = grantId ? this.grant(grantId) : null;
    const total = BigInt(grant?.total || this.config.ownerLimit);
    return { totalAtomic: String(total), spentAtomic: String(spent), reservedAtomic: String(reserved), availableAtomic: String(total > spent + reserved ? total - spent - reserved : 0n), dailySpentAtomic: String(today), dailyAvailableAtomic: grant ? String(BigInt(grant.daily) > today + reserved ? BigInt(grant.daily) - today - reserved : 0n) : null, perPaymentAtomic: grant?.per_payment, dailyAtomic: grant?.daily };
  }
  purchase(id, grantId) {
    const p = this.db.prepare('SELECT * FROM purchases WHERE id=? AND grant_id=?').get(id, grantId);
    if (!p) throw new AppError('not_found', 'Purchase not found', 404);
    return p;
  }
  payment(id, grantId) { return this.db.prepare('SELECT * FROM payments WHERE id=? AND grant_id=?').get(id, grantId); }
  reserve(grantId, purchaseId, key) {
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM payments WHERE grant_id=? AND idempotency_key=?').get(grantId, key);
      if (existing) {
        if (existing.purchase_id !== purchaseId) throw new AppError('idempotency_conflict', 'This key is already bound to another purchase', 409);
        return { payment: existing, fresh: false };
      }
      const purchase = this.purchase(purchaseId, grantId);
      const duplicate = this.db.prepare('SELECT * FROM payments WHERE purchase_id=?').get(purchaseId);
      if (duplicate) return { payment: duplicate, fresh: false };
      const grant = this.active(grantId);
      if (purchase.expires <= now()) throw new AppError('quote_expired', 'Prepare a new purchase; this quote expired', 409);
      const amount = BigInt(purchase.amount);
      const budget = this.budget(grantId); const owner = this.budget();
      if (amount > BigInt(grant.per_payment) || amount > BigInt(budget.availableAtomic) || amount > BigInt(budget.dailyAvailableAtomic) || amount > BigInt(owner.availableAtomic)) throw new AppError('budget_exceeded', 'Payment exceeds the agent or owner budget', 403);
      const id = randomUUID(); const time = now();
      this.db.prepare('INSERT INTO payments(id,purchase_id,grant_id,idempotency_key,amount,state,budget_day,created,updated) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(id, purchaseId, grantId, key, purchase.amount, 'reserved', day(), time, time);
      return { payment: this.payment(id, grantId), fresh: true };
    });
  }
  update(id, state, fields = {}) {
    const allowed = new Set(['payload', 'receipt', 'result', 'error']);
    for (const key of Object.keys(fields)) if (!allowed.has(key)) throw new Error('Invalid payment field');
    const names = Object.keys(fields);
    this.db.prepare(`UPDATE payments SET state=?,updated=?${names.map(k => `,${k}=?`).join('')} WHERE id=?`)
      .run(state, now(), ...Object.values(fields), id);
  }
  recover() {
    // Signing only constructs a payload: no transaction is broadcast until submitting.
    this.db.prepare("UPDATE payments SET state='failed',error='Interrupted before submission',updated=? WHERE state IN ('reserved','signing')").run(now());
    this.db.prepare("UPDATE payments SET state='unknown',error='Restart interrupted submission; budget retained',updated=? WHERE state='submitting'").run(now());
    this.db.exec("UPDATE orders SET state='unknown' WHERE state='submitting'");
  }
  close() { this.db.close(); }
}
