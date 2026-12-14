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
  propose,
  encodeProposal,
  signProposal,
  finalizeProposal,
  isAdmin,
} from '../../../blue_modules/neurai/multivault/proposals';
import { Block, Btn, Info, Title, money, ratio, short, Field, Option, TransferCode, type Run } from './UI';
import { Summary } from './VaultOverview';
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

export function Editor({
  v,
  state,
  run,
  accept,
  kind,
  next,
}: {
  v: Vault;
  state: Snapshot;
  run: Run;
  accept: (a: Action, roles: string[], blocks?: number) => Promise<void>;
  kind: Action['kind'];
  next?: Vault;
}) {
  const admin = kind === 'migrate' || kind === 'reserve' || kind === 'issue';
  const rule = admin ? v.admin! : v.pay;
  const [selected, select] = useState(rule.roles.length === rule.required ? rule.roles : []);
  const [dest, setDest] = useState('');
  const [amount, setAmount] = useState('');
  const [name, setName] = useState('');
  const assets = Object.keys(state.assets).filter(x => !x.endsWith('!') && !x.startsWith('&'));
  const [publicMode, setPublicMode] = useState(false);
  const [blocks, setBlocks] = useState('144');
  function submit() {
    const submitAction = (a: Action) => accept(a, selected, publicMode ? Number(blocks) : undefined);
    if (kind === 'migrate') return submitAction({ kind, next: next!.code });
    if (kind === 'issue') return submitAction({ kind, to: dest, name: v.root + '/' + name });
    const raw = xnaToSats(amountFromInput(amount.replace(',', '.'))).toString();
    if (kind === 'reserve') return submitAction({ kind, amount: raw, to: v.pay.address });
    if (kind === 'asset') return submitAction({ kind, name, amount: raw, to: dest });
    return submitAction({ kind, to: dest, amount: raw });
  }
  return (
    <>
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
          {loc.multivault.choose} · {ratio(selected.length, rule.required)}
        </Title>
        <Info>{loc.multivault.fixed}</Info>
        {rule.roles.map(r =>
          state.unavailable.includes(r) ? (
            <Info key={r} warn>
              {r} · {loc.multivault.unavailable}
            </Info>
          ) : (
            <Option
              key={r}
              title={r}
              sub={state.roles.find(c => c.asset === r)?.address}
              multiple
              on={selected.includes(r)}
              select={() => select(selected.includes(r) ? selected.filter(x => x !== r) : [...selected, r])}
            />
          ),
        )}
        <Title>{loc.multivault.coordination}</Title>
        <Option title={loc.multivault.direct} on={!publicMode} select={() => setPublicMode(false)} />
        <Option title={loc.multivault.onChain} on={publicMode} select={() => setPublicMode(true)} />
        {publicMode && (
          <>
            <Info warn>{loc.multivault.publicWarning}</Info>
            <Field title={loc.multivault.voteBlocks} value={blocks} set={x => setBlocks(x.replace(/[^0-9]/g, '').slice(0, 4))} amount />
          </>
        )}
        <Btn
          title={loc.multivault.review}
          primary
          disabled={
            (publicMode && (Number(blocks) < MIN_VOTE_BLOCKS || Number(blocks) > MAX_VOTE_BLOCKS)) ||
            selected.length !== rule.required ||
            selected.some(r => state.unavailable.includes(r)) ||
            (kind === 'asset' && !name)
          }
          onPress={() => run(submit)}
        />
      </Block>
    </>
  );
}

export async function makeProposal(wallet: TWallet, v: Vault, a: Action, roles: string[]) {
  const chain = await connectVault(wallet.getBackend());
  return propose(chain, v, a, roles);
}

export function ActionSummary({
  v,
  a,
  review,
  id,
  onChain = false,
}: {
  v: Vault;
  a: Action;
  id: string;
  onChain?: boolean;
  review: Pick<Review, 'assetInput' | 'burn' | 'nextHolders' | 'fee' | 'change' | 'rule'>;
}) {
  const { rule, fee, change } = review;
  const next = a.kind === 'migrate' ? parseVault(a.next) : undefined;
  return (
    <>
      <Block>
        <Title>{actionName(a.kind)}</Title>
        <Info>
          {loc.multivault.from} · {rule.address}
        </Info>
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
        <Info>
          {loc.multivault.change} · {money(change)} → {rule.address}
        </Info>
        <Info>
          {loc.multivault.fee} · {money(fee)}
        </Info>
        <Info emphasis>
          {loc.multivault.spent} · {money(fee + review.burn + (a.kind === 'payment' || a.kind === 'reserve' ? BigInt(a.amount) : 0n))}
        </Info>
        {!onChain && <Info>{loc.multivault.personal} · 0 XNA</Info>}
        <Info>
          {loc.multivault.proposalId} · {id}
        </Info>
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
  done,
  signers,
}: {
  v: Vault;
  review: Review;
  record: VaultRecord;
  wallet: TWallet;
  run: Run;
  keep: (p: Proposal) => Promise<void>;
  done: (p: Proposal, txid: string) => Promise<void>;
  signers: TWallet[];
}) {
  const { p, participants } = review;
  const a = p.action;
  const saved = record.proposals.some(prev => encodeProposal(prev) === encodeProposal(p));
  const count = p.signatures.filter(Boolean).length;
  const [share, setShare] = useState(false);
  const [agree, setAgree] = useState(false);
  const { requireUnlock } = useConnectApprovalGate();
  const [chosen, select] = useState(wallet.getID());
  const [choosing, setChoosing] = useState(false);
  const signer = signers.find(w => w.getID() === chosen);
  const complete = count === participants.length;
  const mine = participants.filter((c, i) => !p.signatures[i] && signer?.weOwnAddress(c.address));
  const sign = async () => {
    if (!signer || !mine.length || !agree || !(await requireUnlock())) return;
    const chain = await connectVault(wallet.getBackend());
    if (signer !== wallet) await connectVault(signer.getBackend());
    const signed = await signProposal(chain, v, p, signer, review.nextHolders);
    await keep(signed);
    setAgree(false);
  };
  const send = async () => {
    if (!complete || !agree || !(await requireUnlock())) return;
    const chain = await connectVault(wallet.getBackend());
    const tx = await finalizeProposal(chain, v, p, review.nextHolders);
    await done(p, await chain.publish(tx.hex));
  };
  return (
    <>
      <ActionSummary v={v} a={a} review={review} id={p.txid} />
      <Block>
        <Title>
          {loc.multivault.signatures} · {ratio(count, participants.length)}
        </Title>
        <Info>{loc.multivault.returns}</Info>
        {participants.map((c, i) => (
          <Info key={c.asset} emphasis={!!p.signatures[i]}>
            {p.signatures[i] ? '✓' : '○'} {c.asset} → {c.address}
          </Info>
        ))}
        {!saved ? (
          <Btn title={loc.multivault.saveProposal} primary onPress={() => run(() => keep(p))} />
        ) : (
          <>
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
                <Info>{mine.length ? mine.map(c => c.asset).join(', ') : loc.multivault.noRole}</Info>
              </>
            )}
            {!choosing && (complete || mine.length > 0) && (
              <>
                <Option
                  title={complete ? loc.multivault.confirmSend : loc.multivault.confirmSign}
                  multiple
                  on={agree}
                  select={() => setAgree(!agree)}
                />
                <Btn
                  primary
                  disabled={!agree}
                  title={complete ? loc.multivault.send : loc.multivault.sign}
                  onPress={() => run(complete ? send : sign)}
                />
              </>
            )}
            <Btn title={loc.multivault.shareProposal} onPress={() => setShare(!share)} />
          </>
        )}
      </Block>
      {saved && share && <TransferCode value={encodeProposal(p)} run={run} />}
    </>
  );
}
