import { address, getAddressEncoder, createSolanaRpc, createTransactionMessage, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, appendTransactionMessageInstruction, compileTransaction, createNoopSigner, signTransactionMessageWithSigners, getTransactionDecoder, getBase64EncodedWireTransaction, getSignatureFromTransaction } from '@solana/kit';
import { AppError } from './store.js';

export async function nativeRequirement(config, id) {
  const { value } = await createSolanaRpc(config.rpc).getLatestBlockhash({ commitment: 'confirmed' }).send({ abortSignal: AbortSignal.timeout(12000) });
  return { scheme: 'sol-transfer', network: config.network, asset: 'native:SOL', amount: config.price, payTo: config.merchantAddress, maxTimeoutSeconds: 120, extra: { orderId: id, payer: config.payerAddress, blockhash: value.blockhash, lastValidBlockHeight: String(value.lastValidBlockHeight) } };
}

function message(q, signer) {
  const data = Buffer.alloc(12); data.writeUInt32LE(2); data.writeBigUInt64LE(BigInt(q.amount), 4);
  let m = setTransactionMessageFeePayerSigner(signer, createTransactionMessage({ version: 0 }));
  m = setTransactionMessageLifetimeUsingBlockhash({ blockhash: q.extra.blockhash, lastValidBlockHeight: BigInt(q.extra.lastValidBlockHeight) }, m);
  m = appendTransactionMessageInstruction({ programAddress: address('11111111111111111111111111111111'), accounts: [{ address: signer.address, role: 3 }, { address: address(q.payTo), role: 1 }], data }, m);
  return appendTransactionMessageInstruction({ programAddress: address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'), accounts: [], data: Buffer.from(q.extra.orderId) }, m);
}

export async function signNative(required, signer) {
  const q = required.accepts[0];
  if (q.extra.payer !== signer.address) throw new Error('Unexpected SOL payer');
  const tx = await signTransactionMessageWithSigners(message(q, signer));
  return { x402Version: 2, resource: required.resource, accepted: q, payload: { transaction: getBase64EncodedWireTransaction(tx) } };
}

export async function verifyNative(config, payload, q) {
  if (config.chain !== 'devnet' || q.asset !== 'native:SOL' || q.scheme !== 'sol-transfer' || q.amount !== config.price || q.payTo !== config.merchantAddress || q.extra.payer !== config.payerAddress) throw new AppError('invalid_payment', 'Invalid SOL payment rules');
  try {
    const tx = getTransactionDecoder().decode(Buffer.from(payload.payload.transaction, 'base64'));
    const expected = compileTransaction(message(q, createNoopSigner(address(config.payerAddress))));
    if (!Buffer.from(tx.messageBytes).equals(Buffer.from(expected.messageBytes)) || Object.keys(tx.signatures).length !== 1) throw new Error('Transaction differs from quote');
    const key = await crypto.subtle.importKey('raw', getAddressEncoder().encode(address(config.payerAddress)), 'Ed25519', false, ['verify']);
    if (!await crypto.subtle.verify('Ed25519', key, tx.signatures[config.payerAddress], tx.messageBytes)) throw new Error('Invalid signature');
    return tx;
  } catch { throw new AppError('invalid_payment', 'SOL transaction or signature differs from the immutable order'); }
}

export async function nativeReceipt(config, tx, submit = false) {
  const rpc = createSolanaRpc(config.rpc);
  const signature = getSignatureFromTransaction(tx);
  if (submit) {
    const returned = await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 0n }).send({ abortSignal: AbortSignal.timeout(12000) });
    if (returned !== signature) throw new Error('Unexpected RPC signature');
  }
  const attempts = submit ? 20 : 1;
  for (let i = 0; i < attempts; i++) {
    const { value } = await rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }).send({ abortSignal: AbortSignal.timeout(12000) });
    const status = value[0];
    if (status?.err) throw new Error('SOL transaction failed');
    if (['confirmed', 'finalized'].includes(status?.confirmationStatus)) return { success: true, network: config.network, transaction: signature, payer: config.payerAddress };
    if (submit) await new Promise(resolve => setTimeout(resolve, 500));
  }
  return null;
}
