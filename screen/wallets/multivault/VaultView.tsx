import React, { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';
import { SettingsCard, SettingsRow, SettingsStaticRow, SettingsSwitchRow } from '../../../components/settings/SettingsUI';
import { useVaultActivity } from '../../../hooks/useVaultActivity';
import type { TWallet } from '../../../class/wallets/types';
import { parseVault, type Vault } from '../../../blue_modules/neurai/multivault/policy';
import { connectVault } from '../../../blue_modules/neurai/multivault/chain';
import { snapshot, type Snapshot, type VaultRecord } from '../../../blue_modules/neurai/multivault/records';
import {
  encodeProposal,
  type Action,
  type Proposal,
  type Review,
  merge,
  inspect,
  recheck,
  parseProposal,
  replacesRequest,
} from '../../../blue_modules/neurai/multivault/proposals';
import { Block, Btn, Info, Title, short, ImportCode, TransferCode, useStartAtTop, type Run } from './UI';
import { Setup } from './Setup';
import { actionName, Editor, makeProposal, ReviewPanel, progressLabel } from './Proposals';
import { createBallot } from '../../../blue_modules/neurai/multivault/ballots';
import { PublicInbox, PublicReview, PublicReceipt, reviewVote, type PublicPage, type PublicResult, type VoteReceipt } from './Ballots';
import { VaultChat } from './VaultChat';
import { VaultHeader, VaultRules, VaultTabs, RemoveVault, type VaultTab } from './VaultOverview';
import { VaultParticipants, VaultBalance } from './VaultHoldings';
import { VaultTransaction } from './VaultTransaction';
import { VaultAddressQR } from './VaultAddressQR';
import { Formation } from './Formation';
import loc from '../../../loc';

interface Props {
  record: VaultRecord;
  wallet: TWallet;
  signers: TWallet[];
  run: Run;
  save: (r: VaultRecord, extra?: VaultRecord) => Promise<void>;
  remove: () => Promise<void>;
  setBackToVault: React.Dispatch<React.SetStateAction<(() => void) | undefined>>;
}
export function VaultView({ record, wallet, run, save, remove, signers, setBackToVault }: Props) {
  const v = useMemo(() => parseVault(record.code), [record.code]);
  const [chatCount, setChatCount] = useState(0);
  const [tab, select] = useState<VaultTab>('overview');
  const [page, show] = useState<PublicPage>();
  const [state, setState] = useState<Snapshot>();
  const [review, setReview] = useState<Review>();
  const [kind, choose] = useState<Action['kind']>();
  const [next, setNext] = useState<Vault>();
  const [showAddress, setShowAddress] = useState(false);
  const [sharing, setSharing] = useState<'vault' | 'funds' | 'reserve'>();
  const [importing, setImporting] = useState(false);
  const [checked, confirm] = useState(false);
  const [receipt, setReceipt] = useState<VoteReceipt>();
  const [message, setMessage] = useState('');
  const subpage = !!(page || review || kind || importing || sharing);
  const issued = record.formation?.txids;
  const last = issued ? issued[issued.length - 1] : record.lastTx;
  const lastId = typeof last === 'string' && /^[a-f0-9]{64}$/.test(last) ? last : undefined;
  const activity = useVaultActivity(wallet, { enabled: !subpage, openCode: record.formation ? '' : v.code, txid: lastId });
  const lastTransaction = lastId && <VaultTransaction key={lastId} wallet={wallet} txid={lastId} details={activity.details} />;
  useStartAtTop([tab, kind, next?.id, sharing, importing, !!page, review?.p.txid, record.formation?.txids.length].join('/'));
  const refresh = async () => {
    setState(undefined);
    setSharing(undefined);
    confirm(false);
    const chain = await connectVault(wallet.getBackend());
    await wallet.getAddressesAsync();
    setState(await snapshot(chain, v));
  };
  const startPayment = async () => {
    setMessage('');
    await refresh();
    choose('payment');
  };
  const open = async (p: Proposal) => {
    const chain = await connectVault(wallet.getBackend());
    const known = record.proposals.find(x => x.txid === p.txid);
    const verified = await inspect(chain, v, p);
    const result = known ? await inspect(chain, v, merge(verified.p, known)) : verified;
    await wallet.getAddressesAsync();
    setReview(result);
  };
  const keep = async (p: Proposal) => {
    const r = await recheck(await connectVault(wallet.getBackend()), v, p, review?.nextHolders ?? []);
    await save({ ...record, proposals: [r.p, ...record.proposals.filter(x => x.txid !== p.txid && !replacesRequest(r.p, x))] });
    setReview(r);
  };
  const reset = useCallback(() => {
    show(undefined);
    setNext(undefined);
    choose(undefined);
    setReview(undefined);
    setSharing(undefined);
    setImporting(false);
  }, []);
  // The header and Android back both return to the tab that opened this page.
  useLayoutEffect(() => {
    if (!subpage) return;
    setBackToVault(() => reset);
    return () => setBackToVault(undefined);
  }, [subpage, setBackToVault, reset]);
  const finish = async (txid: string, action?: Action, proposalId?: string, notice?: VoteReceipt) => {
    const extra =
      action?.kind === 'migrate' ? { code: action.next, label: record.label + ' · ' + loc.multivault.updated, proposals: [] } : undefined;
    // The network has already accepted the transaction. Even if local storage
    // fails, leave the signing screen and report what was actually sent.
    try {
      await save({ ...record, proposals: record.proposals.filter(x => x.txid !== proposalId), lastTx: txid }, extra);
    } finally {
      const showReceipt = notice && notice.intent.kind !== 'recover';
      setReceipt(showReceipt ? notice : undefined);
      setMessage(showReceipt ? '' : action ? loc.multivault.broadcast : loc.multivault.returned);
      if (notice) select('proposals');
      reset();
      setState(undefined);
      confirm(false);
    }
  };
  const done = (p: Proposal, txid: string) => finish(txid, p.action, p.txid);
  const sentPublic = (txid: string, result: PublicResult) =>
    result.kind === 'execute'
      ? finish(txid, result.review.plan.action)
      : finish(txid, undefined, undefined, { txid, intent: result.intent, draft: result.draft });
  const erase = (proposal?: Proposal) =>
    Alert.alert(loc.multivault.remove, proposal ? loc.multivault.stillValid : loc.multivault.forgetWarning, [
      { text: loc._.cancel, style: 'cancel' },
      {
        text: loc.multivault.remove,
        style: 'destructive',
        onPress: () =>
          run(() => (proposal ? save({ ...record, proposals: record.proposals.filter(p => p.txid !== proposal.txid) }) : remove())),
      },
    ]);
  const back = <Btn title={loc.multivault.returnVault} onPress={reset} />;
  if (record.formation)
    return (
      <>
        <Formation {...{ v, wallet, record, run, save, lastTransaction }} />
        <RemoveVault onPress={() => erase()} />
      </>
    );
  if (page)
    return (
      <>
        <PublicReview {...{ v, wallet, run, page }} refresh={show} done={sentPublic} />
        {back}
      </>
    );
  if (review)
    return (
      <>
        <ReviewPanel key={review.p.txid} {...{ v, review, record, wallet, signers, run, keep, open, done }} />
        {record.proposals.some(p => encodeProposal(p) === encodeProposal(review.p)) && (
          <VaultChat
            key={JSON.stringify((review.p.availability ?? review.p.signatures).map(Boolean))}
            {...{ v, wallet, record, save, run, open, review }}
          />
        )}
        {back}
      </>
    );
  if (kind === 'migrate' && !next)
    return (
      <>
        <Setup wallet={wallet} previous={v} run={run} accept={async candidate => setNext(parseVault(candidate.code))} />
        {back}
      </>
    );
  if (kind && state)
    return (
      <>
        <Editor
          {...{ v, state, wallet, run, kind, next }}
          accept={async (a, choice) => {
            if (choice) {
              const chain = await connectVault(wallet.getBackend());
              const created = await createBallot(chain, v, a, choice.blocks);
              const prepared = await reviewVote(chain, v, wallet, created, choice.role, choice.kind);
              show({ review: created, draft: true, prepared });
              return;
            }
            const result = await makeProposal(wallet, v, a);
            await open(result);
          }}
        />
        {back}
      </>
    );
  if (importing)
    return (
      <>
        <ImportCode title={loc.multivault.importProposal} run={run} accept={async text => open(parseProposal(v, text))} />
        {back}
      </>
    );
  const verified = !!state && state.rootMatches && !state.unavailable.length;
  const canReceive = verified && checked;
  const participants = state && <VaultParticipants {...{ wallet, state, checked, confirm }} />;
  if (sharing)
    return (
      <>
        <Title>
          {sharing === 'vault' ? loc.multivault.shareVault : sharing === 'reserve' ? loc.multivault.adminAddress : loc.multivault.contract}
        </Title>
        <Info emphasis>{record.label}</Info>
        <Info warn>
          {sharing === 'vault' ? loc.multivault.keepCopy : sharing === 'reserve' ? loc.multivault.reserveHint : loc.multivault.testOnly}
        </Info>
        <TransferCode
          run={run}
          plain={sharing !== 'vault'}
          value={sharing === 'vault' ? v.code : sharing === 'reserve' ? v.admin!.address : v.pay.address}
        />
        {back}
      </>
    );

  const inbox = activity.results.get(v.code);
  const publicFirst = !!receipt || !record.proposals.length;
  const publicInbox = <PublicInbox {...{ wallet, v, run, activity }} open={show} />;
  const pending = record.proposals.length + (inbox?.pending.length ?? 0) + (record.chatToken ? chatCount : 0);
  return (
    <>
      <VaultHeader v={v} name={record.label} wallet={wallet} onQR={() => setShowAddress(true)} />
      {showAddress && (
        <VaultAddressQR
          name={record.label}
          address={v.pay.address}
          checked={canReceive}
          problem={state && (!state.rootMatches ? loc.multivault.moved : state.unavailable.length ? loc.multivault.unavailable : undefined)}
          close={() => setShowAddress(false)}
        />
      )}
      <VaultTabs tab={tab} select={select} count={pending} />
      {!!message && <Info emphasis>{message}</Info>}
      {tab === 'overview' && (
        <>
          <Btn id="VaultProposePayment" primary title={actionName('payment')} onPress={() => run(startPayment)} />
          <VaultRules v={v} />
          <VaultBalance state={state} hidden={!!wallet.hideBalance} refresh={() => run(refresh)} />
          {participants}
          {state && checked && (
            <>
              <SettingsCard>
                {canReceive && <SettingsRow icon="qr-code-2" title={loc.multivault.receive} onPress={() => setSharing('funds')} />}
                <SettingsRow icon="layers" divider={canReceive} title={actionName('asset')} onPress={() => choose('asset')} />
              </SettingsCard>
              {v.admin && (state.rootMatches || state.reserve !== undefined) && (
                <SettingsCard>
                  {state.reserve !== undefined && (
                    <>
                      <SettingsStaticRow icon="admin-panel-settings" title={loc.multivault.reserve} subtitle={loc.multivault.reserveHint} />
                      {canReceive && (
                        <SettingsRow icon="qr-code-2" title={loc.multivault.fundReserve} onPress={() => setSharing('reserve')} />
                      )}
                      {state.reserve > 0n && (
                        <SettingsRow icon="swap-horiz" divider title={actionName('reserve')} onPress={() => choose('reserve')} />
                      )}
                    </>
                  )}
                  {state.rootMatches && (
                    <>
                      <SettingsRow
                        icon="add-circle-outline"
                        divider={state.reserve !== undefined}
                        title={actionName('issue')}
                        onPress={() => choose('issue')}
                      />
                      <SettingsRow icon="admin-panel-settings" divider title={actionName('migrate')} onPress={() => choose('migrate')} />
                    </>
                  )}
                </SettingsCard>
              )}
            </>
          )}
          {lastTransaction}
        </>
      )}
      {tab === 'proposals' && (
        <>
          {receipt && (
            <PublicReceipt key={receipt.txid} {...{ receipt, inbox, run, v, wallet }} open={show} dismiss={() => setReceipt(undefined)} />
          )}
          {publicFirst && publicInbox}
          <Block>
            <Title>
              {loc.multivault.proposals} · {record.proposals.length}
            </Title>
            {record.proposals.map(p => (
              <React.Fragment key={p.txid}>
                <Btn
                  title={actionName(p.action.kind) + ' · ' + progressLabel(v, p) + ' · ' + short(p.txid)}
                  onPress={() => run(() => open(p))}
                />
                <Btn title={loc.multivault.removeProposal} onPress={() => erase(p)} />
              </React.Fragment>
            ))}
            <Btn title={loc.multivault.importProposal} onPress={() => setImporting(true)} />
          </Block>
          {!publicFirst && publicInbox}
        </>
      )}
      <VaultChat {...{ v, wallet, record, save, run, open }} visible={tab === 'proposals'} onPending={setChatCount} />
      {tab === 'settings' && (
        <>
          <SettingsCard>
            <SettingsRow icon="ios-share" title={loc.multivault.shareVault} onPress={() => setSharing('vault')} />
            <SettingsSwitchRow
              divider
              icon="notifications-none"
              title={loc.multivault.watch}
              subtitle={loc.multivault.watchHint}
              value={!!record.watchVotes}
              onValueChange={watchVotes => run(() => save({ ...record, watchVotes }))}
              switchTestID="VaultWatchVotes"
            />
          </SettingsCard>
          <RemoveVault onPress={() => erase()} />
        </>
      )}
    </>
  );
}
