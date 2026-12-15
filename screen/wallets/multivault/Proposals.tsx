import React, { useState } from 'react';
import { useConnectApprovalGate } from '../../../hooks/useConnectApprovalGate';
import type { TWallet } from '../../../class/wallets/types';
import { amountFromInput, xnaToSats, satsToXna } from '../../../blue_modules/neurai/amounts';
import { parseVault, type Vault } from '../../../blue_modules/neurai/multivault/policy';
import { connectVault } from '../../../blue_modules/neurai/multivault/chain';
import { MAX_VOTE_BLOCKS, MIN_VOTE_BLOCKS } from '../../../blue_modules/neurai/multivault/ballots';
import type { Snapshot, VaultRecord } from '../../../blue_modules/neurai/multivault/records';
import {
  type Action,
  type Proposal,
  type Review,
  requestSigners,
  prepareJoint,
  offerToSign,
  policyFor,
  encodeProposal,
  signProposal,
  finalizeProposal,
  isAdmin,
} from '../../../blue_modules/neurai/multivault/proposals';
import { Block, Btn, Info, Title, money, ratio, short, Field, Option, TransferCode, type Run } from './UI';
import { Summary } from './VaultOverview';
import { VaultParticipants } from './VaultHoldings';
import loc from '../../../loc';

export function actionName(kind: Action['kind']) {
  switch (kind) {
    case 'payment':
      return loc.multivault.pay;
    case 'asset':
      return loc.multivault.asset;
    case 'issue':
      return loc.multivault.issue;
    case 'migrate':
      return loc.multivault.migrate;
    case 'reserve':
      return loc.multivault.release;
  }
}

export type VoteChoice = { role: string; kind: 'approve' | 'announce'; blocks: number };

export function Editor({
  v,
  wallet,
  state,
  run,
  accept,
  kind,
  next,
}: {
  v: Vault;
  state: Snapshot;
  wallet: TWallet;
  run: Run;
  accept: (a: Action, choice?: VoteChoice) => Promise<void>;
  kind: Action['kind'];
  next?: Vault;
}) {
  const admin = kind === 'migrate' || kind === 'reserve' || kind === 'issue';
  const rule = admin ? v.admin! : v.pay;
  const available = rule.roles.filter(r => !state.unavailable.includes(r)).length;
  const [dest, setDest] = useState('');
  const [amount, setAmount] = useState('');
  const [name, setName] = useState('');
  const assets = Object.keys(state.assets).filter(x => !x.endsWith('!') && !x.startsWith('&'));
  const [publicMode, setPublicMode] = useState(false);
  const [blocks, setBlocks] = useState('144');
  const mine = state.roles.filter(coin => rule.roles.includes(coin.asset) && wallet.weOwnAddress(coin.address));
  const [picked, pick] = useState('');
  const ownRole = mine.length === 1 ? mine[0].asset : picked;
  const needsCheck = kind === 'payment' && (!state.rootMatches || new Set(state.roles.map(c => c.address)).size !== state.roles.length);
  const [checked, confirm] = useState(false);
  const disabled =
    (needsCheck && !checked) ||
    available < rule.required ||
    (kind === 'asset' && !name) ||
    (publicMode && (!ownRole || Number(blocks) < MIN_VOTE_BLOCKS || Number(blocks) > MAX_VOTE_BLOCKS));
  function submit(vote?: VoteChoice['kind']) {
    const submitAction = (a: Action) => accept(a, vote ? { role: ownRole, kind: vote, blocks: Number(blocks) } : undefined);
    if (kind === 'migrate') return submitAction({ kind, next: next!.code });
    if (kind === 'issue') return submitAction({ kind, to: dest, name: v.root + '/' + name });
    const raw = xnaToSats(amountFromInput(amount.replace(',', '.'))).toString();
    if (kind === 'reserve') return submitAction({ kind, amount: raw, to: v.pay.address });
    if (kind === 'asset') return submitAction({ kind, name, amount: raw, to: dest });
    return submitAction({ kind, to: dest, amount: raw });
  }
  return (
    <>
      {needsCheck && <VaultParticipants {...{ wallet, state, checked, confirm }} />}
      <Block>
        <Title>{actionName(kind)}</Title>
        <Info emphasis>{money(admin ? (state.reserve ?? state.funds) : state.funds)}</Info>
        <Info>{rule.address}</Info>
        {kind === 'asset' && (
          <>
            {assets.map(a => (
              <Option title={a} sub={satsToXna(state.assets[a])} key={a} on={name === a} select={() => setName(a)} />
            ))}
            {!assets.length && <Info>{loc.multivault.noAssets}</Info>}
          </>
        )}
        {kind === 'issue' && (
          <>
            <Field
              title={v.root + '/…'}
              value={name}
              set={x => setName(x.trim().toUpperCase())}
              placeholder={'R' + String(v.pay.roles.length + 1).padStart(2, '0')}
            />
            <Info warn>{loc.multivault.newRole}</Info>
          </>
        )}
        {kind === 'migrate' ? (
          <Info warn>{loc.multivault.migrateWarning}</Info>
        ) : kind === 'reserve' ? (
          <Info>
            {loc.multivault.to} · {v.pay.address}
          </Info>
        ) : (
          <Field title={loc.multivault.to} value={dest} set={x => setDest(x.trim())} scan />
        )}
        {kind !== 'migrate' && kind !== 'issue' && (
          <Field
            title={loc.multivault.amount + ' · ' + (kind === 'asset' ? name : 'XNA')}
            amount
            placeholder="0.00"
            value={amount}
            set={setAmount}
          />
        )}
      </Block>
      {next && <Summary v={next} />}
      <Block>
        <Title>
          {loc.multivault.requiredApprovals} · {ratio(rule.required, rule.roles.length)}
        </Title>
        <Info>{rule.roles.join(' · ')}</Info>
        {available < rule.roles.length && (
          <Info warn>
            {loc.multivault.unavailable} · {rule.roles.filter(r => state.unavailable.includes(r)).join(', ')}
          </Info>
        )}
        <Info>
          {publicMode ? loc.multivault.anyVote : rule.required === rule.roles.length ? loc.multivault.allRequired : loc.multivault.anyJoint}
        </Info>
        <Title>{loc.multivault.coordination}</Title>
        <Option title={loc.multivault.direct} on={!publicMode} select={() => setPublicMode(false)} />
        <Option title={loc.multivault.onChain} on={publicMode} select={() => setPublicMode(true)} />
        {publicMode ? (
          <>
            <Info warn>{loc.multivault.publicWarning}</Info>
            <Field title={loc.multivault.voteBlocks} value={blocks} set={x => setBlocks(x.replace(/[^0-9]/g, '').slice(0, 4))} amount />
            {mine.length === 0 ? (
              <Info warn>{loc.multivault.noPublicRole}</Info>
            ) : (
              <>
                <Title>{loc.multivault.askVote}</Title>
                <Info>{loc.multivault.oneTx}</Info>
                {mine.length > 1 ? (
                  <>
                    <Info emphasis>{loc.multivault.chooseOwn}</Info>
                    {mine.map(c => (
                      <Option key={c.asset} title={c.asset} sub={c.address} on={ownRole === c.asset} select={() => pick(c.asset)} />
                    ))}
                  </>
                ) : (
                  <Info emphasis>
                    {loc.multivault.mine} · {ownRole}
                  </Info>
                )}
                <Btn
                  id="VaultReviewWithVote"
                  primary
                  title={loc.multivault.reviewVote}
                  disabled={disabled}
                  onPress={() => run(() => submit('approve'))}
                />
                <Btn
                  id="VaultReviewOnly"
                  title={loc.multivault.reviewOnly}
                  disabled={disabled}
                  onPress={() => run(() => submit('announce'))}
                />
              </>
            )}
          </>
        ) : (
          <Btn title={loc.multivault.review} primary disabled={disabled} onPress={() => run(() => submit())} />
        )}
      </Block>
    </>
  );
}

export async function makeProposal(wallet: TWallet, v: Vault, a: Action) {
  return requestSigners(await connectVault(wallet.getBackend()), v, a);
}

export function progressLabel(v: Vault, p: Proposal) {
  const count = (p.availability ?? p.signatures).filter(Boolean).length;
  return (p.availability ? loc.multivault.available + ' · ' : '') + ratio(count, policyFor(v, p.action).required);
}

export function ActionSummary({
  v,
  a,
  review,
  id,
  onChain = false,
  request = false,
}: {
  v: Vault;
  a: Action;
  id: string;
  onChain?: boolean;
  request?: boolean;
  review: Pick<Review, 'assetInput' | 'burn' | 'nextHolders' | 'fee' | 'change' | 'rule'>;
}) {
  const { rule, fee, change } = review;
  const [details, toggleDetails] = useState(false);
  const next = a.kind === 'migrate' ? parseVault(a.next) : undefined;
  return (
    <>
      <Block>
        <Title>{actionName(a.kind)}</Title>
        {a.kind === 'migrate' ? (
          <Info warn>{loc.multivault.migrateWarning}</Info>
        ) : (
          <Info emphasis>
            {loc.multivault.to} · {a.to}
          </Info>
        )}
        {'amount' in a && (
          <Title>
            {satsToXna(BigInt(a.amount))} {a.kind === 'asset' ? a.name : 'XNA'}
          </Title>
        )}
        {a.kind === 'asset' && (
          <Info>
            {loc.multivault.change} · {satsToXna(review.assetInput - BigInt(a.amount))} {a.name}
          </Info>
        )}
        {a.kind === 'issue' && (
          <>
            <Info warn>{loc.multivault.newRole}</Info>
            <Info emphasis>
              {a.name} + {a.name}! · {loc.multivault.burn} {money(review.burn)}
            </Info>
          </>
        )}
        {isAdmin(a) && a.kind !== 'reserve' && (
          <Info emphasis>
            {v.root}! → {next?.admin?.address ?? v.admin?.address}
          </Info>
        )}
        {request && <Info emphasis>{loc.multivault.estimate}</Info>}
        <Info>
          {loc.multivault.from} · {rule.address}
        </Info>
        <Info>
          {loc.multivault.change} · {money(change)} → {short(rule.address)}
        </Info>
        <Info>
          {loc.multivault.fee} · {money(fee)}
        </Info>
        <Info emphasis>
          {loc.multivault.spent} · {money(fee + review.burn + (a.kind === 'payment' || a.kind === 'reserve' ? BigInt(a.amount) : 0n))}
        </Info>
        {!onChain && <Info>{loc.multivault.personal} · 0 XNA</Info>}
        <Btn title={details ? loc.multivault.hideDetails : loc.multivault.details} onPress={() => toggleDetails(!details)} />
        {details && (
          <>
            <Info>
              {request || onChain ? loc.multivault.requestId : loc.multivault.proposalId} · {id}
            </Info>
            <Info>
              {loc.multivault.change} · {money(change)} → {rule.address}
            </Info>
          </>
        )}
      </Block>
      {next && (
        <>
          <Summary v={next} />
          <Block>
            <Title>{loc.multivault.participants}</Title>
            {next.pay.roles.map((name, i) => (
              <Info key={name}>
                {name} → {review.nextHolders[i]}
              </Info>
            ))}
            {new Set(review.nextHolders).size !== review.nextHolders.length && <Info warn>{loc.multivault.duplicateWarning}</Info>}
            <Info warn>{loc.multivault.transferWarning}</Info>
          </Block>
        </>
      )}
    </>
  );
}

export function ReviewPanel({
  v,
  review,
  record,
  wallet,
  run,
  keep,
  open,
  done,
  signers,
}: {
  v: Vault;
  review: Review;
  record: VaultRecord;
  wallet: TWallet;
  run: Run;
  keep: (p: Proposal) => Promise<void>;
  open: (p: Proposal) => Promise<void>;
  done: (p: Proposal, txid: string) => Promise<void>;
  signers: TWallet[];
}) {
  const { p, participants } = review;
  const a = p.action;
  const saved = record.proposals.some(prev => encodeProposal(prev) === encodeProposal(p));
  const request = !!p.availability;
  const count = (p.availability ?? p.signatures).filter(Boolean).length;
  const [share, setShare] = useState(false);
  const [agree, setAgree] = useState(false);
  const { requireUnlock } = useConnectApprovalGate();
  const [chosen, select] = useState(wallet.getID());
  const [choosing, setChoosing] = useState(false);
  const signer = signers.find(w => w.getID() === chosen);
  const complete = count >= review.rule.required;
  const responded = (asset: string, i: number) => !!(p.availability ? p.availability[review.rule.roles.indexOf(asset)] : p.signatures[i]);
  const mine = participants.filter((c, i) => !responded(c.asset, i) && signer?.weOwnAddress(c.address));
  const answered = saved && participants.some((c, i) => responded(c.asset, i) && signer?.weOwnAddress(c.address));
  const pendingMine = !complete && mine.length > 0;
  const signTitle = request
    ? saved
      ? loc.multivault.offer
      : loc.multivault.saveOffer
    : saved
      ? loc.multivault.sign
      : loc.multivault.signSave;
  const saveTitle = pendingMine
    ? request
      ? loc.multivault.saveOnly
      : loc.multivault.saveUnsigned
    : request
      ? loc.multivault.saveRequest
      : loc.multivault.saveProposal;
  const sign = async () => {
    if (!signer || !mine.length || !agree || !(await requireUnlock())) return;
    const chain = await connectVault(wallet.getBackend());
    if (signer !== wallet) await connectVault(signer.getBackend());
    const signed = request ? await offerToSign(chain, v, review, signer) : await signProposal(chain, v, p, signer, review.nextHolders);
    await keep(signed);
    setAgree(false);
  };
  const send = async () => {
    if (!saved || request || !complete || !agree || !(await requireUnlock())) return;
    const chain = await connectVault(wallet.getBackend());
    const tx = await finalizeProposal(chain, v, p, review.nextHolders);
    await done(p, await chain.publish(tx.hex));
  };
  return (
    <>
      <ActionSummary v={v} a={a} review={review} id={p.txid} request={request} />
      <Block>
        <Title>
          {request ? loc.multivault.available : loc.multivault.signatures} · {ratio(count, review.rule.required)}
        </Title>
        <Info>{request ? (complete ? loc.multivault.prepareHint : loc.multivault.availabilityHint) : loc.multivault.returns}</Info>
        {participants.map((c, i) => (
          <Info key={c.asset} emphasis={responded(c.asset, i)}>
            {responded(c.asset, i) ? '✓' : '○'} {c.asset} → {c.address}
          </Info>
        ))}
        {pendingMine && <Title>{request ? loc.multivault.askAvailable : loc.multivault.askSign}</Title>}
        {!complete && (
          <>
            <Info>
              {loc.multivault.signWith} · {signer?.getLabel()} · {short(chosen)}
            </Info>
            {signers.length > 1 && (
              <Btn
                title={choosing ? loc._.cancel : loc.multivault.otherSigner}
                onPress={() => {
                  setAgree(false);
                  setChoosing(!choosing);
                }}
              />
            )}
            {choosing &&
              signers.map(w => (
                <Option
                  key={w.getID()}
                  title={w.getLabel()}
                  sub={short(w.getID())}
                  on={chosen === w.getID()}
                  select={() =>
                    run(async () => {
                      await w.getAddressesAsync();
                      select(w.getID());
                      setAgree(false);
                      setChoosing(false);
                    })
                  }
                />
              ))}
            <Info emphasis={answered}>
              {mine.length
                ? mine.map(c => c.asset).join(', ')
                : answered
                  ? request
                    ? loc.multivault.availableSent
                    : loc.multivault.savedSignature
                  : loc.multivault.noRole}
            </Info>
          </>
        )}
        {saved && request && complete && (
          <Btn
            primary
            title={loc.multivault.prepareJoint}
            onPress={() => run(async () => open(await prepareJoint(await connectVault(wallet.getBackend()), v, review)))}
          />
        )}
        {!choosing && ((saved && complete && !request) || pendingMine) && (
          <>
            <Option
              title={complete ? loc.multivault.confirmSend : request ? loc.multivault.confirmAvailable : loc.multivault.confirmSign}
              multiple
              on={agree}
              select={() => setAgree(!agree)}
            />
            <Btn primary disabled={!agree} title={complete ? loc.multivault.send : signTitle} onPress={() => run(complete ? send : sign)} />
          </>
        )}
        {saved ? (
          <Btn title={request ? loc.multivault.shareRequest : loc.multivault.shareProposal} onPress={() => setShare(!share)} />
        ) : (
          <Btn
            title={saveTitle}
            primary={!pendingMine}
            onPress={() =>
              run(() => {
                setAgree(false);
                return keep(p);
              })
            }
          />
        )}
      </Block>
      {saved && share && <TransferCode value={encodeProposal(p)} run={run} />}
    </>
  );
}
