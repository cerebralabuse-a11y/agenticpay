import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

export const NETWORKS = {
  devnet: { network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', asset: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', rpc: 'https://api.devnet.solana.com' },
  mainnet: { network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', asset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', rpc: 'https://api.mainnet-beta.solana.com' },
};

export function loadConfig() {
  const dataDir = resolve(process.env.DATA_DIR || 'data');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = resolve(dataDir, 'local-secrets.json');
  if (!existsSync(path)) writeFileSync(path, JSON.stringify({ ownerToken: randomBytes(32).toString('hex'), encryptionKey: randomBytes(32).toString('hex'), merchantToken: randomBytes(32).toString('hex') }), { mode: 0o600, flag: 'wx' });
  const secrets = JSON.parse(readFileSync(path, 'utf8'));
  const chain = process.env.SOLANA_NETWORK || 'devnet';
  const mode = process.env.PAYMENT_MODE || 'simulation';
  if (!NETWORKS[chain] || !['simulation', 'solana'].includes(mode)) throw new Error('Use SOLANA_NETWORK=devnet|mainnet and PAYMENT_MODE=simulation|solana');
  if (chain === 'mainnet' && process.env.ALLOW_MAINNET !== 'true') throw new Error('Mainnet requires explicit ALLOW_MAINNET=true');
  const currency = process.env.PAYMENT_CURRENCY || 'USDC';
  if (!['SOL', 'USDC'].includes(currency) || (currency === 'SOL' && (chain !== 'devnet' || mode !== 'solana'))) throw new Error('Native SOL payments require solana mode on devnet');
  const port = Number(process.env.PORT || 4020);
  const config = {
    ...secrets, dataDir, chain, mode, port, ...NETWORKS[chain], currency, decimals: currency === 'SOL' ? 9 : 6,
    ...(currency === 'SOL' ? { asset: 'native:SOL' } : {}),
    ownerToken: process.env.OWNER_TOKEN || secrets.ownerToken,
    encryptionKey: process.env.WALLET_ENCRYPTION_KEY || secrets.encryptionKey,
    rpc: process.env.SOLANA_RPC_URL || NETWORKS[chain].rpc,
    facilitatorUrl: process.env.FACILITATOR_URL || 'https://facilitator.payai.network',
    merchantAddress: process.env.MERCHANT_ADDRESS || '',
    price: currency === 'SOL' ? '1000000' : '10000', ownerLimit: process.env.OWNER_BUDGET_ATOMIC || '1000000',
    baseUrl: `http://127.0.0.1:${port}`,
  };
  if (!/^[0-9a-f]{64}$/i.test(config.encryptionKey)) throw new Error('Encryption key must be 32 bytes encoded as hex');
  if (!/^\d{1,18}$/.test(config.ownerLimit) || BigInt(config.ownerLimit) <= 0n) throw new Error('Invalid OWNER_BUDGET_ATOMIC');
  return config;
}
