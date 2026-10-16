import { openSync, existsSync, readFileSync, unlinkSync, writeSync, closeSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig } from './config.js';
import { getWallet } from './wallet.js';
import { Store } from './store.js';
import { PaymentAdapter } from './adapter.js';
import { PaymentService } from './service.js';
import { createApp } from './app.js';

const config = loadConfig();
const lockPath = resolve(config.dataDir, 'server.lock');
if (existsSync(lockPath)) {
  const pid = Number(readFileSync(lockPath, 'utf8'));
  let alive = true;
  try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') alive = false; }
  if (alive) throw new Error('Another server may be using this DATA_DIR; stop it first');
  unlinkSync(lockPath);
}
const lock = openSync(lockPath, 'wx', 0o600);
writeSync(lock, String(process.pid));
closeSync(lock);
process.on('exit', () => { try { unlinkSync(lockPath); } catch { /* Already removed. */ } });
const signer = await getWallet(config);
if (!config.merchantAddress) config.merchantAddress = (await getWallet(config, 'merchant')).address;
if (config.merchantAddress === signer.address) throw new Error('Merchant must have a different wallet from the payer');
config.payerAddress = signer.address;
const store = new Store(resolve(config.dataDir, 'payments.sqlite'), config);
const service = new PaymentService(store, new PaymentAdapter(config, signer), config);
const app = createApp(store, service, config, signer.address);
const server = app.listen(config.port, '127.0.0.1', () => {
  store.recover();
  console.log(`Agentic Pay: ${config.baseUrl} (${config.mode} / ${config.chain})`);
  console.log(`Owner token: ${config.ownerToken}`);
  console.log(`Spending wallet: ${signer.address}`);
  if (config.mode === 'simulation') console.log('SIMULATION: no blockchain transaction or real money movement.');
});
server.on('error', error => { console.error(error.message); process.exit(1); });
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  server.close(() => { store.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
