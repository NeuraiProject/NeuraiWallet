import React, { useState } from 'react';
import { useConnectApprovalGate } from '../../../hooks/useConnectApprovalGate';
import type { TWallet } from '../../../class/wallets/types';
import { check, type Vault } from '../../../blue_modules/neurai/multivault/policy';
import { connectVault } from '../../../blue_modules/neurai/multivault/chain';
import type { VaultRecord } from '../../../blue_modules/neurai/multivault/records';
import { remaining, prepareIssue, signIssue } from '../../../blue_modules/neurai/multivault/transactions';
import { Block, Btn, Info, Title, money, ratio, type Run } from './UI';
import { VaultHeader, VaultRules } from './VaultOverview';
import loc from '../../../loc';

export function Formation({
  v,
  record,
  wallet,
  run,
  save,
}: {
  v: Vault;
  record: VaultRecord;
  wallet: TWallet;
  run: Run;
  save: (r: VaultRecord) => Promise<void>;
}) {
  const { requireUnlock } = useConnectApprovalGate();
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof prepareIssue>>>();
  const f = record.formation!;
  const names = remaining(v, f);
  const last = f.txids[f.txids.length - 1];
  const reset = async () => {
    const chain = await connectVault(wallet.getBackend());
    check(f.pending && (await chain.status(f.pending)) === 'unknown', loc.multivault.checkPending);
    const retry = { ...f, pending: undefined };
    const next = await prepareIssue(chain, wallet, v, retry);
    await save({ ...record, formation: retry });
    setPreview(next);
  };
  const refresh = async () => {
    const chain = await connectVault(wallet.getBackend());
    if (f.pending) {
      check(await chain.confirmed(f.pending), loc.multivault.wait);
      await save({ ...record, formation: { ...f, txids: [...f.txids, f.pending], pending: undefined }, lastTx: f.pending });
      return;
    }
    if (last) check(await chain.confirmed(last), loc.multivault.wait);
    if (names.length) {
      setPreview(await prepareIssue(chain, wallet, v, f));
    } else {
      check((await chain.discover(v.root!)).code === v.code, loc.multivault.mismatch);
      const holders = await chain.roles(v);
      check(
        holders.every((c, i) => c.address === f.destinations[i]),
        loc.multivault.mismatch,
      );
      await save({ ...record, formation: undefined });
    }
  };
  const sign = async () => {
    if (!preview || !(await requireUnlock())) return;
    const chain = await connectVault(wallet.getBackend());
    const signed = await signIssue(chain, wallet, v, f, preview.txid);
    // Journal the txid before sending. If the socket drops after acceptance,
    // the next launch checks this exact tx instead of issuing a second time.
    await save({ ...record, formation: { ...f, pending: signed.txid } });
    setPreview(undefined);
    await chain.publish(signed.hex);
    await save({ ...record, formation: { ...f, txids: [...f.txids, signed.txid] }, lastTx: signed.txid });
  };
  return (
    <>
      <VaultHeader v={v} wallet={wallet} name={record.label} pending />
      <Block>
        <Title>
          {loc.multivault.issues} · {ratio(f.txids.length, f.txids.length + names.length)}
        </Title>
        <Info>
          {loc.multivault.funder} · {wallet.getLabel()}
        </Info>
        <Info warn>{loc.multivault.stages}</Info>
        {f.existing && <Info warn>{loc.multivault.cede}</Info>}
        {last && (
          <Info>
            {loc.multivault.last} · {last}
          </Info>
        )}
        {f.pending ? (
          <>
            <Info warn>{loc.multivault.checkPending}</Info>
            <Info>{f.pending}</Info>
            <Btn title={loc.multivault.retry} onPress={() => run(reset)} />
          </>
        ) : names.length > 0 ? (
          <Info emphasis>{names[0]}</Info>
        ) : (
          <Info>{loc.multivault.verify}</Info>
        )}
        {!preview && (
          <Btn title={f.pending || !names.length ? loc.multivault.refresh : loc.multivault.prepare} primary onPress={() => run(refresh)} />
        )}
      </Block>
      {preview && !f.pending && (
        <Block>
          <Title>
            {loc.multivault.issue} · {preview.name}
          </Title>
          <Info>
            {loc.multivault.issueTo} · {preview.destination}
          </Info>
          <Info>
            {loc.multivault.change} · {money(preview.change)} → {preview.changeAddress}
          </Info>
          <Info emphasis>
            {loc.multivault.burn} · {money(preview.cost)}
          </Info>
          <Info>
            {loc.multivault.fee} · {money(preview.fee)}
          </Info>
          {preview.closing && (
            <Info warn>
              {loc.multivault.closure} {v.root}! → {v.admin?.address}
            </Info>
          )}
          <Btn title={loc.multivault.signIssue} primary onPress={() => run(sign)} />
          <Btn title={loc._.cancel} onPress={() => setPreview(undefined)} />
        </Block>
      )}
      <VaultRules v={v} />
      <Block>
        <Title>{loc.multivault.participants}</Title>
        {f.destinations.map((to, i) => (
          <Info key={to}>
            {v.pay.roles[i]} → {to}
          </Info>
        ))}
      </Block>
    </>
  );
}
