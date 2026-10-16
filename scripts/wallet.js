import { loadConfig } from '../src/config.js';
import { getWallet, balances } from '../src/wallet.js';
const config = loadConfig();
const signer = await getWallet(config);
console.log(JSON.stringify({ address: signer.address, chain: config.chain, currency: config.currency, ...(config.currency === 'SOL' ? {} : { usdcMint: config.asset }), ...await balances(config, signer.address) }, null, 2));
