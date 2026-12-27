/** Exercise the packaged Seldon worker over the app bridge, with a synthetic
 * testnet branch. No wallet data or transactions leave this process. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { assertSeldonDeposit, computeTxid, parseTransaction, serializeTransaction } from '@neuraiproject/neurai-create-transaction';
import { PROFILE, TESTNET, isSeldonAddress } from '@neuraiproject/neurai-privacy';
import { PrivacyHostBridge } from '../../blue_modules/neurai/privacy/bridge';
import { SeldonChain } from '../../blue_modules/neurai/privacy/chain';
import type { PoolRpc } from '../../blue_modules/neurai/privacy/wallet';

const origin = 'https://privacy-host.neurai.invalid/';
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH });
try {
  const page = await browser.newPage();
  const html = readFileSync(process.env.PRIVACY_HOST_HTML ?? 'privacy-host/dist/privacy-host.html', 'utf8');
  await page.route('**/*', route =>
    route.request().url() === origin ? route.fulfill({ body: html, contentType: 'text/html' }) : route.abort(),
  );
  const bridge = new PrivacyHostBridge({
    send: text => page.evaluate(t => (window as any).__neuraiPrivacyHost.receive(t), text).catch(() => bridge.crashed()),
  });
  page.on('pageerror', () => bridge.crashed());
  await page.exposeFunction('__appReceive', (text: string) => bridge.receive(text));
  await page.addInitScript(() => {
    (window as any).ReactNativeWebView = { postMessage: (text: string) => (window as any).__appReceive(text) };
  });
  await page.goto(origin);

  const script = '5320' + 'ab'.repeat(32);
  const previousTx = serializeTransaction({
    version: 2,
    inputs: [{ txid: '22'.repeat(32), vout: 0, sequence: 0xffffffff, scriptSigHex: '' }],
    outputs: [{ valueSats: 110000000n, scriptPubKeyHex: script }],
    vrefin: [],
    locktime: 0,
  });
  const blocks: string[] = [];
  const hash = (h: number) => h.toString(16).padStart(64, '0');
  let moved = false;
  let downloaded = 0;
  let compact = false;
  let pages = 0;
  const rpc = async (method: string, params: unknown[]) => {
    const tip = compact ? 150000 : blocks.length + 9;
    switch (method) {
      case 'getblockchaininfo':
        return { chain: 'test', seldon: { activation_height: 10, active_at_tip: tip >= 10, active_for_next_block: true } };
      case 'getseldonstate':
        return {
          protocol: 'Seldon',
          profile: PROFILE,
          version: 1,
          active: tip >= 10,
          height: tip,
          blockhash: hash(tip),
          ...(compact ? { updates_max_blocks: 4096, leaves: 3, spent: 1 } : {}),
        };
      case 'getseldonupdates': {
        pages++;
        const [start, end] = params.map(Number);
        return {
          format: 'seldon-updates-v1',
          genesis: TESTNET,
          profile: PROFILE,
          activation_height: 10,
          startheight: start,
          endheight: end,
          previousblockhash: hash(start - 1),
          blockhash: hash(end),
          leaves: 3,
          spent: 1,
          blocks:
            start === 10
              ? blocks.map((hex, i) => ({
                  height: 10 + i,
                  hash: hash(10 + i),
                  previousblockhash: hash(9 + i),
                  tx: [{ txid: computeTxid(hex), hex }],
                }))
              : [],
        };
      }
      case 'getblockhash':
        return params[0] === 0 ? TESTNET : hash(Number(params[0]));
      case 'getblock': {
        downloaded++;
        const height = parseInt(String(params[0]), 16);
        const hex = blocks[height - 10];
        return { hash: hash(height), previousblockhash: hash(height - 1), height, tx: [{ hex, txid: computeTxid(hex) }] };
      }
      case 'getrawtransaction':
        return previousTx;
      case 'getbestblockhash':
        return hash(moved ? tip + 1 : tip);
      default:
        throw new Error('Unexpected public method');
    }
  };
  const chain = new SeldonChain(rpc as PoolRpc, () => {});
  await bridge.open(new Uint8Array(64).fill(22), 2, chain.read);
  const destination = await bridge.call('address', 1);
  assert(isSeldonAddress(destination));
  assert.match(await bridge.call('exportViewKey', 1), /^xsview1/);
  assert.match(await bridge.call('exportAuditKey', 1), /^xsaudit1/);
  await bridge.call('sync');
  const deposit = await bridge.call('prepareDeposit', previousTx, 0, '100000000', '10000000', 0);
  assertSeldonDeposit(deposit, { previousTx, vout: 0, amount: '100000000', fee: '10000000' });
  blocks.push(deposit);
  await bridge.call('sync');
  assert.equal((await bridge.call('balance', 0)).confirmed, '100000000');
  const payment = await bridge.call('send', '30000000', '10000000', destination, 0);
  blocks.push(payment);
  moved = true;
  await assert.rejects(bridge.call('sync'));
  assert(chain.moved);
  await assert.rejects(bridge.call('balance', 0));
  moved = false;
  await bridge.call('sync');
  assert(!chain.moved);
  const proof = await bridge.call('paymentProof', computeTxid(payment), 0);
  assert.equal(proof.blockhash, hash(11));
  assert(await bridge.call('verifyPayment', proof.txid, 11, destination, '30000000', proof.proof));
  assert(!(await bridge.call('verifyPayment', proof.txid, 11, destination, '30000001', proof.proof)));
  const withdrawal = await bridge.call('withdraw', '20000000', '10000000', script, 1);
  assert.equal(parseTransaction(withdrawal).outputs[1].valueSats, 20000000n);
  blocks.push(withdrawal);
  await bridge.call('sync');
  assert.equal((await bridge.call('balance', 1)).confirmed, '0');
  assert.equal((await bridge.call('balance', 0)).confirmed, '60000000');
  const receipts = await bridge.call('transactions');
  assert.equal(receipts.length, 3);
  assert.equal(receipts.find(r => r.account === 1)?.spent_by, computeTxid(withdrawal));
  assert.equal(downloaded, blocks.length);
  blocks.pop();
  await bridge.call('sync');
  assert.equal((await bridge.call('balance', 1)).confirmed, '30000000');
  await assert.rejects(bridge.call('withdraw', '20000000', '10000000', script, 1));
  const beforePages = downloaded;
  compact = true;
  await bridge.call('sync');
  assert.equal(pages, 37);
  assert.equal(downloaded, beforePages);
  assert.equal((await bridge.call('balance', 1)).confirmed, '30000000');
  assert.equal((await bridge.call('balance', 0)).confirmed, '60000000');
  await bridge.call('close');
  chain.close();
  console.log('Seldon WebView OK: SLA1, deposit, split, payment proof, read keys, withdrawal, moving tip and rollback.');
} finally {
  await browser.close();
}
