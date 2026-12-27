import AsyncStorage from '@react-native-async-storage/async-storage';
import { computeTxid, parseTransaction } from '@neuraiproject/neurai-create-transaction';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { Buffer } from 'buffer';
import { SELDON_POOL_ID, type Payment } from './wallet';

/** Wallet kinds backed by the same seed share their Seldon notes. Keep a
 * single encrypted, retryable transaction across app and wallet restarts. */
export class PendingPayment {
  private closed = false;
  private readonly name: string;
  private readonly key: Uint8Array;
  constructor(seed: Uint8Array) {
    const salt = utf8ToBytes(SELDON_POOL_ID);
    this.key = hkdf(sha256, seed, salt, 'NeuraiWallet/Seldon/pending/v1', 32);
    this.name = 'seldon_pending_' + bytesToHex(hkdf(sha256, seed, salt, 'NeuraiWallet/Seldon/index/v1', 32));
  }

  async load(): Promise<Payment | null> {
    const encoded = await AsyncStorage.getItem(this.name);
    if (this.closed) throw new Error('Pending store closed');
    if (encoded === null) return null;
    const bytes = Buffer.from(encoded, 'base64');
    const clear = xchacha20poly1305(this.key, bytes.subarray(0, 24)).decrypt(bytes.subarray(24));
    try {
      const payment: Payment = JSON.parse(Buffer.from(clear).toString('utf8'));
      if (computeTxid(payment.raw) !== payment.txid) throw new Error('Invalid pending transaction');
      return payment;
    } finally {
      clear.fill(0);
    }
  }

  async save(payment: Payment) {
    if (computeTxid(payment.raw) !== payment.txid) throw new Error('Invalid transaction');
    const existing = await this.load();
    if (this.closed) throw new Error('Pending store closed');
    // Keep the original encrypted intent through review and restarts. Only
    // replace it on explicit approval of the deposit spending its exact output.
    if (existing?.txid !== payment.txid && (existing || payment.funding)) {
      const inputs = parseTransaction(payment.raw).inputs;
      if (
        existing?.action !== 'funding' ||
        payment.action !== 'deposit' ||
        !existing.deposit ||
        existing.account !== payment.account ||
        existing.deposit.amount !== payment.amount ||
        existing.deposit.fee !== payment.fee ||
        payment.funding?.txid !== existing.txid ||
        inputs.length !== 1 ||
        inputs[0].txid !== existing.txid ||
        inputs[0].vout !== payment.funding.vout
      )
        throw new Error('Resolve the pending Seldon transaction first');
    }
    const nonce = globalThis.crypto.getRandomValues(new Uint8Array(24));
    const clear = utf8ToBytes(JSON.stringify(payment));
    try {
      const encrypted = xchacha20poly1305(this.key, nonce).encrypt(clear);
      await AsyncStorage.setItem(this.name, Buffer.concat([nonce, encrypted]).toString('base64'));
    } finally {
      clear.fill(0);
    }
  }

  async clear(txid: string) {
    if ((await this.load())?.txid === txid) await AsyncStorage.removeItem(this.name);
  }

  close() {
    this.closed = true;
    this.key.fill(0);
  }
}
