import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { createKeyPairSignerFromPrivateKeyBytes, address, createSolanaRpc } from '@solana/kit';

export async function getWallet(config, role = 'spending') {
  const path = resolve(config.dataDir, `${role}-wallet.json`);
  const key = Buffer.from(config.encryptionKey, 'hex');
  if (!existsSync(path)) {
    const seed = randomBytes(32);
    const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(seed), cipher.final()]);
    writeFileSync(path, JSON.stringify({ address: signer.address, iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), ciphertext: ciphertext.toString('hex') }), { flag: 'wx', mode: 0o600 });
    seed.fill(0);
    return signer;
  }
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(stored.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(stored.tag, 'hex'));
  const seed = Buffer.concat([decipher.update(Buffer.from(stored.ciphertext, 'hex')), decipher.final()]);
  try {
    const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
    if (signer.address !== stored.address) throw new Error('Wallet address mismatch');
    return signer;
  } finally { seed.fill(0); }
}

export async function balances(config, walletAddress) {
  const rpc = createSolanaRpc(config.rpc);
  const options = { abortSignal: AbortSignal.timeout(12000) };
  if (config.currency === 'SOL') { const sol = await rpc.getBalance(address(walletAddress)).send(options); return { solLamports: String(sol.value), balanceAtomic: String(sol.value), currency: 'SOL' }; }
  const [sol, tokens] = await Promise.all([
    rpc.getBalance(address(walletAddress)).send(options),
    rpc.getTokenAccountsByOwner(address(walletAddress), { mint: address(config.asset) }, { encoding: 'jsonParsed' }).send(options),
  ]);
  const atomic = tokens.value.reduce((sum, account) => sum + BigInt(account.account.data.parsed.info.tokenAmount.amount), 0n);
  return { solLamports: String(sol.value), usdcAtomic: String(atomic) };
}
