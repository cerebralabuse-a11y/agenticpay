import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Store } from '../src/store.js';
import { NETWORKS } from '../src/config.js';
import { PaymentAdapter } from '../src/adapter.js';
import { PaymentService } from '../src/service.js';
import { createApp } from '../src/app.js';

export async function fixture(t, overrides = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'agentic-pay-test-'));
  const config = { ...NETWORKS.devnet, dataDir, mode: 'simulation', chain: 'devnet', ownerToken: randomBytes(32).toString('hex'), merchantToken: randomBytes(32).toString('hex'), merchantAddress: '11111111111111111111111111111111', price: '10000', ownerLimit: '1000000', baseUrl: '', ...overrides };
  const store = new Store(join(dataDir, 'test.sqlite'), config);
  const adapter = new PaymentAdapter(config, null);
  const service = new PaymentService(store, adapter, config);
  const app = createApp(store, service, config, 'Test spending wallet');
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  config.baseUrl = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, token, body, method) => {
    const response = await fetch(`${config.baseUrl}${path}`, { method: method || (body ? 'POST' : 'GET'), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  const grant = (limits = {}) => store.createGrant({ name: 'Test agent', totalAtomic: '50000', perPaymentAtomic: '20000', dailyAtomic: '50000', expiresAt: new Date(Date.now() + 3600000).toISOString(), ...limits });
  const prepare = grantId => service.prepare(grantId, { merchantId: 'csv-converter', serviceId: 'convert', csv: 'name,qty\napples,2\nbread,1', maxAmountAtomic: '10000' });
  async function close() {
    await new Promise(resolve => server.close(resolve));
    store.close();
    const target = resolve(dataDir);
    if (!target.startsWith(resolve(tmpdir()) + sep) || !target.includes('agentic-pay-test-')) throw new Error('Refusing unexpected cleanup path');
    rmSync(target, { recursive: true, force: true });
  }
  if (t) t.after(close);
  return { config, store, adapter, service, app, server, request, grant, prepare, close };
}
