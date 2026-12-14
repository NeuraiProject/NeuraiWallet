import React, { useState } from 'react';
import type { useVaultActivity } from '../../../hooks/useVaultActivity';
import { useConnectApprovalGate } from '../../../hooks/useConnectApprovalGate';
import type { TWallet } from '../../../class/wallets/types';
import { check, type Vault } from '../../../blue_modules/neurai/multivault/policy';
import { policyFor } from '../../../blue_modules/neurai/multivault/proposals';
import { connectVault } from '../../../blue_modules/neurai/multivault/chain';
import {
  executeBallot,
  inspectBallot,
  prepareVote,
  signVote,
  type BallotReview,
  type VoteReview,
} from '../../../blue_modules/neurai/multivault/ballots';
import { Block, Btn, Info, Option, Title, money, ratio, short, type Run, useStartAtTop } from './UI';
import { actionName, ActionSummary } from './Proposals';
import loc from '../../../loc';

interface Props {
  wallet: TWallet;
  v: Vault;
  run: Run;
}
export type PublicPage = { review: BallotReview; draft?: boolean } | { recovery: VoteReview };

export function PublicInbox({
  wallet,
  v,
  run,
  open,
  activity,
}: { open: (page: PublicPage) => void; activity: ReturnType<typeof useVaultActivity> } & Props) {
  const { results, refresh, failed } = activity;
  const data = results.get(v.code);
  return (
    <Block>
      <Title>
        {loc.multivault.publicInbox}
        {data ? ' · ' + data.pending.length : ''}
      </Title>
      {failed ? <Info warn>{loc.multivault.scanFailed}</Info> : !data ? <Info>{loc.multivault.scanning}</Info> : null}
      {data && (
        <>
          <Info>
            {loc.multivault.height} · {data.height}
          </Info>
          {!data.index && <Info>{loc.multivault.noIndex}</Info>}
          {data.partial && <Info warn>{loc.multivault.incomplete}</Info>}
          {data.pending.map(plan => {
            const approvals = data.votes.filter(vote => vote.plan.hash === plan.hash).length;
            return (
              <Btn
                key={plan.hash}
                title={
                  actionName(plan.action.kind) + ' · ' + ratio(approvals, policyFor(v, plan.action).required) + ' · ' + short(plan.hash)
                }
                onPress={() => run(async () => open({ review: await inspectBallot(await connectVault(wallet.getBackend()), v, plan) }))}
              />
            );
          })}
          {data.votes
            .filter(e => wallet.weOwnAddress(e.back))
            .map(({ plan, role }) => (
              <React.Fragment key={role}>
                <Info>
                  {loc.multivault.locked} · {role} · {loc.multivault.expiry} {plan.T}
                </Info>
                {plan.T <= data.height && (
                  <Btn
                    title={loc.multivault.recover + ' · ' + role}
                    onPress={() =>
                      run(async () => {
                        const chain = await connectVault(wallet.getBackend());
                        open({ recovery: await prepareVote(chain, v, wallet, { kind: 'recover', role, plan }) });
                      })
                    }
                  />
                )}
              </React.Fragment>
            ))}
        </>
      )}
      <Btn title={loc.multivault.refreshVotes} onPress={refresh} />
    </Block>
  );
}

export function PublicReview({
  wallet,
  v,
  run,
  page,
  done,
  refresh,
}: Props & {
  page: PublicPage;
  done: (txid: string, executed?: BallotReview) => Promise<void>;
  refresh: (page: PublicPage) => void;
}) {
  const r = 'review' in page ? page.review : undefined;
  const draft = 'draft' in page && page.draft;
  const [vote, preview] = useState<VoteReview | undefined>('recovery' in page ? page.recovery : undefined);
  const [agree, confirm] = useState(false);
  const { requireUnlock } = useConnectApprovalGate();
  const count = r?.voters.filter(p => p.vote).length ?? 0;
  const ready = !!r && count >= r.rule.required;
  const intent = vote?.intent;
  useStartAtTop((intent?.kind ?? 'public') + (intent?.role ?? ''));
  const prepare = async (role: string, kind: 'announce' | 'approve') => {
    if (!r) return;
    const chain = await connectVault(wallet.getBackend());
    const prepared = await prepareVote(chain, v, wallet, { kind, role, plan: r.plan });
    check(prepared.nextHolders.join() === r.nextHolders.join(), 'Role holders have changed');
    confirm(false);
    preview(prepared);
  };
  const send = async () => {
    if (!agree || !(await requireUnlock())) return;
    const chain = await connectVault(wallet.getBackend());
    if (vote) {
      const tx = await signVote(chain, v, wallet, vote);
      await done(await chain.publish(tx.hex));
    } else if (ready && r) {
      const tx = await executeBallot(chain, v, r);
      await done(await chain.publish(tx.hex), r);
    }
  };
  const submit =
    intent?.kind === 'recover'
      ? loc.multivault.recover
      : intent?.kind === 'approve'
        ? loc.multivault.approveVote
        : intent?.kind === 'announce'
          ? loc.multivault.announce
          : loc.multivault.executeVote;
  return (
    <>
      {r && (
        <>
          <Block>
            <Title>
              {loc.multivault.onChain} · {ratio(count, r.rule.required)}
            </Title>
            <Info emphasis>
              {loc.multivault.expiry} · {r.plan.T}
            </Info>
            <Info warn>{loc.multivault.publicWarning}</Info>
            {draft && <Info>{loc.multivault.announceHint}</Info>}
          </Block>
          <ActionSummary v={v} a={r.plan.action} review={{ ...r, fee: r.tx.fee, change: r.tx.change }} id={r.plan.hash} onChain />
          <Block>
            <Title>{loc.multivault.returns}</Title>
            {r.plan.open && <Info>{loc.multivault.openFee}</Info>}
            {!!r.unavailable.length && (
              <Info warn>
                {loc.multivault.unavailable} · {r.unavailable.join(', ')}
              </Info>
            )}
            {r.voters.map(p => (
              <React.Fragment key={p.coin.asset}>
                <Info emphasis={!!p.vote}>
                  {p.vote ? '✓' : '○'} {p.coin.asset} → {p.holder}
                </Info>
                {!ready && !p.vote && !vote && r.voters.length >= r.rule.required && wallet.weOwnAddress(p.holder) && (
                  <>
                    {draft && (
                      <Btn
                        title={loc.multivault.announce + ' · ' + p.coin.asset}
                        onPress={() => run(() => prepare(p.coin.asset, 'announce'))}
                      />
                    )}
                    <Btn
                      primary
                      title={loc.multivault.approveVote + ' · ' + p.coin.asset}
                      onPress={() => run(() => prepare(p.coin.asset, 'approve'))}
                    />
                  </>
                )}
              </React.Fragment>
            ))}
            {!vote && !ready && !r.voters.some(p => !p.vote && wallet.weOwnAddress(p.holder)) && <Info>{loc.multivault.noRole}</Info>}
            {!vote && !draft && (
              <Btn
                title={loc.multivault.refreshVotes}
                onPress={() =>
                  run(async () => {
                    const updated = await inspectBallot(await connectVault(wallet.getBackend()), v, r.plan);
                    confirm(false);
                    refresh({ review: updated });
                  })
                }
              />
            )}
          </Block>
        </>
      )}
      {(vote || ready) && (
        <Block>
          <Title>{submit}</Title>
          {vote && (
            <>
              <Info>
                {vote.intent.role} → {vote.destination}
              </Info>
              {vote.destination !== vote.holder && (
                <Info>
                  {loc.multivault.returnOwner} · {vote.holder}
                </Info>
              )}
              <Info>
                {loc.multivault.expiry} · {vote.intent.plan.T}
              </Info>
              <Info>
                {loc.multivault.funder} · {wallet.getLabel()}
              </Info>
              <Info emphasis>
                {loc.multivault.personalFee} · {money(vote.tx.fee)}
              </Info>
              <Info>
                {loc.multivault.change} · {money(vote.tx.change)} → {vote.change}
              </Info>
              {vote.intent.kind === 'approve' && <Info warn>{loc.multivault.lockWarning}</Info>}
              {vote.intent.kind === 'announce' && <Info warn>{loc.multivault.announceHint}</Info>}
            </>
          )}
          <Option multiple title={loc.multivault.confirmPublic} on={agree} select={() => confirm(!agree)} />
          <Btn primary disabled={!agree} title={submit} onPress={() => run(send)} />
          {vote && r && (
            <Btn
              title={loc._.cancel}
              onPress={() => {
                confirm(false);
                preview(undefined);
              }}
            />
          )}
        </Block>
      )}
    </>
  );
}
