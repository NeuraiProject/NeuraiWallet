import React, { useMemo, useState } from 'react';
import { Alert } from 'react-native';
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
} from '../../../blue_modules/neurai/multivault/proposals';
import { satsToXna } from '../../../blue_modules/neurai/amounts';
import { Block, Btn, Info, Option, Title, Summary, money, ratio, short, ImportCode, TransferCode, useStartAtTop, type Run } from './UI';
import { Setup } from './Setup';
import { actionName, Editor, makeProposal, ReviewPanel } from './Proposals';
import { createBallot, type BallotReview } from '../../../blue_modules/neurai/multivault/ballots';
import { PublicInbox, PublicReview, type PublicPage } from './Ballots';
import { VaultChat } from './VaultChat';
import { Formation } from './Formation';
import loc from '../../../loc';

interface Props {
  record: VaultRecord;
  wallet: TWallet;
  signers: TWallet[];
  run: Run;
  save: (r: VaultRecord, extra?: VaultRecord) => Promise<void>;
  remove: () => Promise<void>;
}
export function VaultView({ record, wallet, run, save, remove, signers }: Props) {
  const v = useMemo(() => parseVault(record.code), [record.code]);
  const [page, show] = useState<PublicPage>();
  const [state, setState] = useState<Snapshot>();
  const [review, setReview] = useState<Review>();
  const [kind, choose] = useState<Action['kind']>();
  const [next, setNext] = useState<Vault>();
  const [sharing, setSharing] = useState<'vault' | 'funds' | 'reserve'>();
  const [importing, setImporting] = useState(false);
  const [checked, confirm] = useState(false);
  const [message, setMessage] = useState('');
  useStartAtTop([kind, next?.id, sharing, importing, !!page, review?.p.txid, record.formation?.txids.length].join('/'));
  const refresh = async () => {
    setState(undefined);
    setSharing(undefined);
    confirm(false);
    const chain = await connectVault(wallet.getBackend());
    await wallet.getAddressesAsync();
    setState(await snapshot(chain, v));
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
    await save({ ...record, proposals: [r.p, ...record.proposals.filter(x => x.txid !== p.txid)] });
    setReview(r);
  };
  const reset = () => {
    show(undefined);
    setNext(undefined);
    choose(undefined);
    setReview(undefined);
    setSharing(undefined);
    setImporting(false);
  };
  const finish = async (txid: string, action?: Action, proposalId?: string) => {
    const extra =
      action?.kind === 'migrate' ? { code: action.next, label: record.label + ' · ' + loc.multivault.updated, proposals: [] } : undefined;
    await save({ ...record, proposals: record.proposals.filter(x => x.txid !== proposalId), lastTx: txid }, extra);
    setMessage(action ? loc.multivault.broadcast : loc.multivault.voteSent);
    reset();
    setState(undefined);
    confirm(false);
  };
  const done = (p: Proposal, txid: string) => finish(txid, p.action, p.txid);
  const sentPublic = (txid: string, executed?: BallotReview) => finish(txid, executed?.plan.action);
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
        <Formation {...{ v, wallet, record, run, save }} />
        <Btn title={loc.multivault.remove} onPress={() => erase()} />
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
        <ReviewPanel {...{ v, review, record, wallet, signers, run, keep, done }} />
        {record.proposals.some(p => encodeProposal(p) === encodeProposal(review.p)) && (
          <VaultChat key={JSON.stringify(review.p.signatures.map(Boolean))} {...{ v, wallet, record, save, run, open, review }} />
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
          {...{ v, state, run, kind, next }}
          accept={async (a, roles, blocks) => {
            if (blocks !== undefined) {
              const chain = await connectVault(wallet.getBackend());
              const created = await createBallot(chain, v, a, roles, blocks);
              show({ review: created, draft: true });
              return;
            }
            const result = await makeProposal(wallet, v, a, roles);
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
  if (sharing)
    return (
      <>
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
  return (
    <>
      <Block>
        <Title>{record.label}</Title>
        {message ? <Info emphasis>{message}</Info> : null}
        {state && (
          <>
            <Title>{money(state.funds)}</Title>
            {Object.entries(state.assets).map(([name, value]) => (
              <Info key={name}>
                {name} · {satsToXna(value)}
              </Info>
            ))}
            {state.reserve !== undefined && (
              <Info>
                {loc.multivault.reserve} · {money(state.reserve)}
              </Info>
            )}
            {!state.rootMatches && <Info warn>{loc.multivault.moved}</Info>}
          </>
        )}
        {record.lastTx && (
          <Info>
            {loc.multivault.last} · {record.lastTx}
          </Info>
        )}
        <Btn primary={!state} title={state ? loc.multivault.refresh : loc.multivault.verify} onPress={() => run(refresh)} />
        <Btn title={loc.multivault.shareVault} onPress={() => setSharing('vault')} />
      </Block>
      <PublicInbox {...{ wallet, v, run }} open={show} />
      <Block>
        <Option
          multiple
          title={loc.multivault.watch}
          on={!!record.watchVotes}
          select={() => run(() => save({ ...record, watchVotes: !record.watchVotes }))}
        />
        <Info>{loc.multivault.watchHint}</Info>
      </Block>
      <VaultChat {...{ v, wallet, record, save, run, open }} />
      <Summary v={v} />
      {state && (
        <>
          <Block>
            <Title>{loc.multivault.participants}</Title>
            {state.roles.map(c => (
              <Info key={c.asset} emphasis={wallet.weOwnAddress(c.address)}>
                {c.asset}
                {wallet.weOwnAddress(c.address) ? ' · ' + loc.multivault.mine : ''} → {c.address}
              </Info>
            ))}
            {state.unavailable.length > 0 && (
              <Info warn>
                {loc.multivault.unavailable} · {state.unavailable.join(', ')}
              </Info>
            )}
            {new Set(state.roles.map(c => c.address)).size !== state.roles.length && <Info warn>{loc.multivault.duplicateWarning}</Info>}
            <Info warn>{loc.multivault.compare}</Info>
            <Option multiple title={loc.multivault.agree} on={checked} select={() => confirm(!checked)} />
          </Block>
          {checked && (
            <Block>
              <Title>{loc.multivault.payments}</Title>
              {state.rootMatches && !state.unavailable.length && (
                <Btn title={loc.multivault.receive} primary onPress={() => setSharing('funds')} />
              )}
              <Btn title={actionName('payment')} onPress={() => choose('payment')} />
              <Btn title={actionName('asset')} onPress={() => choose('asset')} />
              {v.admin && (
                <>
                  <Title>{loc.multivault.admin}</Title>
                  {state.reserve !== undefined && (
                    <>
                      <Info>{loc.multivault.reserveHint}</Info>
                      {state.rootMatches && !state.unavailable.length && (
                        <Btn title={loc.multivault.fundReserve} onPress={() => setSharing('reserve')} />
                      )}
                      {state.reserve > 0n && <Btn title={actionName('reserve')} onPress={() => choose('reserve')} />}
                    </>
                  )}
                  {state.rootMatches && (
                    <>
                      <Btn title={actionName('issue')} onPress={() => choose('issue')} />
                      <Btn title={actionName('migrate')} onPress={() => choose('migrate')} />
                    </>
                  )}
                </>
              )}
            </Block>
          )}
        </>
      )}
      <Block>
        <Title>
          {loc.multivault.proposals} · {record.proposals.length}
        </Title>
        {record.proposals.map(p => (
          <React.Fragment key={p.txid}>
            <Btn
              title={
                actionName(p.action.kind) + ' · ' + ratio(p.signatures.filter(Boolean).length, p.signatures.length) + ' · ' + short(p.txid)
              }
              onPress={() => run(() => open(p))}
            />
            <Btn title={loc.multivault.removeProposal} onPress={() => erase(p)} />
          </React.Fragment>
        ))}
        <Btn title={loc.multivault.importProposal} onPress={() => setImporting(true)} />
      </Block>
      <Btn title={loc.multivault.remove} onPress={() => erase()} />
    </>
  );
}
