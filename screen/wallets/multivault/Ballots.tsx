import React, { useState } from 'react';
import type { useVaultActivity } from '../../../hooks/useVaultActivity';
import { useConnectApprovalGate } from '../../../hooks/useConnectApprovalGate';
import type { TWallet } from '../../../class/wallets/types';
import { check, type Vault } from '../../../blue_modules/neurai/multivault/policy';
import { policyFor } from '../../../blue_modules/neurai/multivault/proposals';
import { connectVault, type VaultChain } from '../../../blue_modules/neurai/multivault/chain';
import {
  executeBallot,
  inspectBallot,
  prepareVote,
  signVote,
  type BallotReview,
  type VoteIntent,
  type BallotInbox,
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
export type PublicPage = { review: BallotReview; draft?: boolean; prepared?: VoteReview } | { recovery: VoteReview };
export type PublicResult = { kind: 'execute'; review: BallotReview } | { kind: 'vote'; intent: VoteIntent; draft: boolean };

export async function reviewVote(
  chain: VaultChain,
  v: Vault,
  wallet: TWallet,
  r: BallotReview,
  role: string,
  kind: 'approve' | 'announce',
) {
  const prepared = await prepareVote(chain, v, wallet, { kind, role, plan: r.plan });
  check(prepared.nextHolders.join() === r.nextHolders.join(), 'Role holders have changed');
  return prepared;
}

export type VoteReceipt = { txid: string; intent: VoteIntent; draft: boolean };

export function PublicReceipt({
  v,
  wallet,
  run,
  receipt,
  inbox,
  open,
  dismiss,
}: Props & {
  receipt: VoteReceipt;
  inbox?: BallotInbox;
  open: (page: PublicPage) => void;
  dismiss: () => void;
}) {
  const {
    intent: { plan, role, kind },
    txid,
    draft,
  } = receipt;
  const [waiting, setWaiting] = useState(false);
  const required = policyFor(v, plan.action).required;
  const votes = inbox?.votes.filter(item => item.plan.hash === plan.hash) ?? [];
  const confirmed = votes.some(item => item.role === role && wallet.weOwnAddress(item.back));
  const ready = votes.length >= required;
  const expired = !!inbox && inbox.height >= plan.T;
  const announcement = kind === 'announce' && !confirmed;
  const title = confirmed
    ? loc.multivault.voteRecorded
    : announcement
      ? loc.multivault.announceSent
      : draft
        ? loc.multivault.voteIncluded
        : loc.multivault.voteSent;
  const review = async () => {
    const chain = await connectVault(wallet.getBackend());
    // An announcement replaces the owner outpoint. Never prepare a second
    // transaction against the old owner, even if the cached index still sees it.
    if (!ready && !(await chain.confirmed(txid))) {
      setWaiting(true);
      return;
    }
    const current = await inspectBallot(chain, v, plan);
    const mine = current.voters.find(p => p.coin.asset === role);
    const canVote =
      announcement && mine && !mine.vote && wallet.weOwnAddress(mine.holder) && current.voters.filter(p => p.vote).length < required;
    const prepared = canVote ? await reviewVote(chain, v, wallet, current, role, 'approve') : undefined;
    open({ review: current, prepared });
  };
  return (
    <Block>
      <Title>{title}</Title>
      <Info>
        {role} · {short(plan.hash)}
      </Info>
      <Info>
        {loc.multivault.expiry} · {plan.T}
      </Info>
      {expired ? (
        <Info warn>{loc.multivault.expired}</Info>
      ) : ready ? (
        <>
          <Info emphasis>{loc.multivault.executeHint}</Info>
          <Btn primary title={loc.multivault.reviewExecution} onPress={() => run(review)} />
        </>
      ) : announcement ? (
        <>
          <Info>{loc.multivault.askLater}</Info>
          {waiting && !inbox?.pending.some(p => p.hash === plan.hash) && <Info emphasis>{loc.multivault.waitingAnnouncement}</Info>}
          <Btn primary title={loc.multivault.reviewMine} onPress={() => run(review)} />
        </>
      ) : (
        <>
          {!confirmed && <Info>{loc.multivault.votePending}</Info>}
          {inbox && (
            <Info emphasis>
              {loc.multivault.confirmedVotes} · {ratio(votes.length, required)}
            </Info>
          )}
          <Info>{loc.multivault.waitVotes}</Info>
        </>
      )}
      <Btn title={!expired && (announcement || ready) ? loc.multivault.later : loc._.ok} onPress={dismiss} />
    </Block>
  );
}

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
            const votes = data.votes.filter(vote => vote.plan.hash === plan.hash);
            const required = policyFor(v, plan.action).required;
            const own = votes.some(vote => wallet.weOwnAddress(vote.back));
            return (
              <Btn
                key={plan.hash}
                title={
                  (votes.length >= required ? loc.multivault.reviewExecution : actionName(plan.action.kind)) +
                  ' · ' +
                  ratio(votes.length, required) +
                  (own ? ' · ✓ ' + loc.multivault.ownVote : '') +
                  ' · ' +
                  short(plan.hash)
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
  done: (txid: string, result: PublicResult) => Promise<void>;
  refresh: (page: PublicPage) => void;
}) {
  const r = 'review' in page ? page.review : undefined;
  const draft = 'draft' in page && !!page.draft;
  const [vote, preview] = useState<VoteReview | undefined>('recovery' in page ? page.recovery : page.prepared);
  const [agree, confirm] = useState(false);
  const [showVoters, setShowVoters] = useState(false);
  const { requireUnlock } = useConnectApprovalGate();
  const count = r?.voters.filter(p => p.vote).length ?? 0;
  const ready = !!r && count >= r.rule.required;
  const intent = vote?.intent;
  useStartAtTop((intent?.kind ?? 'public') + (intent?.role ?? ''));
  const prepare = async (role: string, kind: 'announce' | 'approve') => {
    if (!r) return;
    const chain = await connectVault(wallet.getBackend());
    const prepared = await reviewVote(chain, v, wallet, r, role, kind);
    confirm(false);
    preview(prepared);
  };
  const send = async () => {
    if (!agree || !(await requireUnlock())) return;
    const chain = await connectVault(wallet.getBackend());
    if (vote) {
      const tx = await signVote(chain, v, wallet, vote);
      await done(await chain.publish(tx.hex), { kind: 'vote', intent: vote.intent, draft });
    } else if (ready && r) {
      const tx = await executeBallot(chain, v, r);
      await done(await chain.publish(tx.hex), { kind: 'execute', review: r });
    }
  };
  const submit =
    intent?.kind === 'recover'
      ? loc.multivault.recover
      : intent?.kind === 'approve'
        ? draft
          ? loc.multivault.publishVote
          : loc.multivault.approveVote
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
            {vote && (
              <Info emphasis>
                {submit} · {vote.intent.role}
              </Info>
            )}
            {intent?.kind === 'announce' && <Info warn>{loc.multivault.noVoteYet}</Info>}
            {!vote && !ready && r.voters.some(p => p.vote && wallet.weOwnAddress(p.holder)) && (
              <Info emphasis>{loc.multivault.votedHere}</Info>
            )}
          </Block>
          <ActionSummary v={v} a={r.plan.action} review={{ ...r, fee: r.tx.fee, change: r.tx.change }} id={r.plan.hash} onChain />
          <Block>
            {vote && (
              <Btn
                title={
                  (showVoters ? loc.multivault.hideParticipants : loc.multivault.participants) +
                  ' · ' +
                  ratio(r.rule.required, r.rule.roles.length)
                }
                onPress={() => setShowVoters(!showVoters)}
              />
            )}
            {(!vote || showVoters) && (
              <>
                <Info>{loc.multivault.returns}</Info>
                {r.plan.open && <Info>{loc.multivault.openFee}</Info>}
              </>
            )}
            {!!r.unavailable.length && (
              <Info warn>
                {loc.multivault.unavailable} · {r.unavailable.join(', ')}
              </Info>
            )}
            {(!vote || showVoters) &&
              r.voters.map(p => (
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
                        title={(draft ? loc.multivault.publishVote : loc.multivault.approveVote) + ' · ' + p.coin.asset}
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
              {!r && (
                <Info>
                  {loc.multivault.expiry} · {vote.intent.plan.T}
                </Info>
              )}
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
          <Btn id="VaultPublicSubmit" primary disabled={!agree} title={submit} onPress={() => run(send)} />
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
