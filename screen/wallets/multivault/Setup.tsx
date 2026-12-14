import React, { useState } from 'react';
import { address, check, createVault, emissionCost, groupRoles, owner, type Vault } from '../../../blue_modules/neurai/multivault/policy';
import { connectVault } from '../../../blue_modules/neurai/multivault/chain';
import type { VaultRecord } from '../../../blue_modules/neurai/multivault/records';
import type { TWallet } from '../../../class/wallets/types';
import { Block, Btn, Count, Field, Info, Option, Title, money, ratio, useStartAtTop, type Run } from './UI';
import { Summary } from './VaultOverview';
import { WalletCard } from './WalletCard';
import loc from '../../../loc';

const indexes = (n: number) => Array.from({ length: n }, (_, i) => i);
const toggle = (ids: number[], id: number) => (ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id]);

export function Setup({
  wallet,
  run,
  accept,
  previous,
}: {
  wallet: TWallet;
  run: Run;
  accept: (r: VaultRecord) => Promise<void>;
  previous?: Vault;
}) {
  const [step, go] = useState(previous ? 1 : 0);
  useStartAtTop(step);
  const [common, setCommon] = useState(true);
  const [depin, setDepin] = useState(previous?.root?.startsWith('&') ?? true);
  const [existing, setExisting] = useState(false);
  const [label, setLabel] = useState('');
  const [name, setName] = useState(previous?.root?.replace(/^&/, '') ?? '');
  const [n, setN] = useState(previous?.pay.roles.length ?? 3);
  const [values, setValues] = useState<string[]>([]);
  const [payments, setPayments] = useState(previous?.pay.required ?? 2);
  const [subset, setSubset] = useState(
    previous ? previous.pay.roles.flatMap((r, i) => (previous.admin?.roles.includes(r) ? [i] : [])) : [0, 1, 2],
  );
  const [required, setRequired] = useState(previous?.admin?.required ?? 3);
  const [votes, setVotes] = useState<number[]>([]);
  const [draft, setDraft] = useState<{ v: Vault; record: VaultRecord; holders: string[] }>();
  const [confirmed, confirm] = useState(false);
  const root = common ? (depin ? '&' : '') + name : undefined;
  const names = indexes(n).map(i => (common ? root + '/R' + String(i + 1).padStart(2, '0') + '!' : (values[i] ?? '')));
  function changeSize(count: number) {
    setN(count);
    setVotes([]);
    setSubset(ids => (count < n ? ids.filter(i => i < count) : [...ids, n]));
    if (!previous) {
      setPayments(Math.floor(count / 2) + 1);
      setRequired(Math.max(2, count - 1));
    }
  }
  function edit(i: number, val: string) {
    setValues(old => {
      const next = old.slice();
      next[i] = val;
      return next;
    });
  }
  function validateRoles() {
    if (common) {
      groupRoles(root!, n);
      if (!previous) {
        const addresses = indexes(n).map(i => address(values[i]?.trim() ?? '', true));
        check(new Set(addresses).size === n, loc.multivault.duplicate);
      }
    } else {
      names.forEach(owner);
      check(new Set(names).size === n, loc.multivault.duplicate);
    }
  }
  async function review() {
    validateRoles();
    const v = createVault({
      root,
      roles: names,
      payments,
      admins: common ? subset.map(i => names[i]) : [],
      required: common ? required : 0,
    });
    check(!previous || v.id !== previous.id, loc.multivault.noChange);
    const record: VaultRecord = { label: label.trim() || root || 'MultiVault ' + v.id.slice(0, 6), code: v.code, proposals: [] };
    if (common && !previous) record.formation = { existing, destinations: indexes(n).map(i => values[i].trim()), txids: [] };
    // Resolve existing tokens before asking the user to confirm the roster.
    const holders = record.formation?.destinations ?? (await (await connectVault(wallet.getBackend())).roles(v)).map(c => c.address);
    setDraft({ v, record, holders });
    confirm(false);
    go(3);
  }
  const changeMode = (shared: boolean) => {
    if (common !== shared) setValues([]);
    setCommon(shared);
  };
  const emptyRole = names.findIndex(r => !r);
  const useRoot = (token: string) => {
    setExisting(true);
    setDepin(token.startsWith('&'));
    setName(token.slice(0, -1).replace(/^&/, ''));
  };
  return (
    <>
      {!previous && (
        <WalletCard
          wallet={wallet}
          compact={step >= 2 || (step === 1 && common)}
          pick={
            step === 0 && common
              ? { kind: 'root', select: useRoot, selected: existing ? root + '!' : undefined }
              : step === 1 && !common && emptyRole >= 0
                ? { kind: 'owner', selected: names, select: token => edit(emptyRole, token) }
                : undefined
          }
        />
      )}
      <Info emphasis>
        {loc.multivault.step} {step + 1} / 4 · {previous ? loc.multivault.migrate : loc.multivault.create}
      </Info>
      {step === 0 && (
        <Block>
          <Field title={loc.multivault.label} value={label} set={setLabel} placeholder="MultiVault" />
          <Title>{loc.multivault.origin}</Title>
          <Option title={loc.multivault.common} sub={loc.multivault.commonHint} on={common} select={() => changeMode(true)} />
          <Option title={loc.multivault.external} sub={loc.multivault.externalHint} on={!common} select={() => changeMode(false)} />
          {common && (
            <>
              <Option title={loc.multivault.depin} sub={loc.multivault.depinCost} on={depin} select={() => setDepin(true)} />
              <Option title={loc.multivault.standard} sub={loc.multivault.standardCost} on={!depin} select={() => setDepin(false)} />
              <Option title={loc.multivault.existing} multiple on={existing} select={() => setExisting(!existing)} />
              {existing && <Info warn>{loc.multivault.cede}</Info>}
              <Field
                title={loc.multivault.name}
                value={name}
                set={v => setName(v.toUpperCase().replace(/^&/, '').replace(/!$/, ''))}
                placeholder="TESORERIA"
              />
              <Info>
                {root}! · {names[0]}
              </Info>
            </>
          )}
          <Btn
            title={loc._.continue}
            primary
            onPress={() =>
              run(async () => {
                if (common) groupRoles(root!, n);
                go(1);
              })
            }
          />
        </Block>
      )}
      {step === 1 && (
        <Block>
          <Title>{loc.multivault.participants}</Title>
          <Count min={2} max={16} n={n} set={size => changeSize(size)} title={loc.multivault.roles} />
          <Info>{previous ? loc.multivault.migrateRoles : common ? loc.multivault.destHint : loc.multivault.ownerHint}</Info>
          {indexes(n).map(i =>
            previous ? (
              <Info key={i}>{names[i]}</Info>
            ) : (
              <React.Fragment key={i}>
                <Field
                  title={common ? names[i] : loc.multivault.role + ' ' + (i + 1)}
                  value={values[i] ?? ''}
                  set={val => edit(i, common ? val.trim() : val.trim().toUpperCase())}
                  placeholder={common ? 't… / tnq1r… / tpq1z…' : 'ALICE!'}
                  scan
                />
                {common && (
                  <Btn
                    title={loc.multivault.useMine}
                    onPress={() =>
                      run(async () => {
                        const own = await wallet.getAddressAsync();
                        check(own, loc.multivault.noAddress);
                        edit(i, own);
                      })
                    }
                  />
                )}
              </React.Fragment>
            ),
          )}
          <Btn
            title={loc._.continue}
            primary
            onPress={() =>
              run(async () => {
                validateRoles();
                go(2);
              })
            }
          />
        </Block>
      )}
      {step === 2 && (
        <>
          <Block>
            <Title>{loc.multivault.rules}</Title>
            <Count min={2} max={n} n={payments} set={setPayments} title={loc.multivault.payments + ' · ' + ratio(payments, n)} />
            {payments === n && <Info warn>{loc.multivault.allPay}</Info>}
            {common && (
              <>
                <Title>{loc.multivault.admin}</Title>
                <Info>{loc.multivault.adminHint}</Info>
                <Btn
                  title={loc.multivault.same}
                  onPress={() => {
                    setSubset(indexes(n));
                    setRequired(payments);
                  }}
                />
                <Btn title={loc.multivault.everyone} onPress={() => setSubset(indexes(n))} />
                {names.map((r, i) => (
                  <Option key={r} title={r} on={subset.includes(i)} multiple select={() => setSubset(toggle(subset, i))} />
                ))}
                <Count
                  max={subset.length}
                  n={required}
                  set={setRequired}
                  title={loc.multivault.admin + ' · ' + ratio(required, subset.length)}
                />
                {required > subset.length && <Info warn>{loc.multivault.badThreshold}</Info>}
                {required === 1 && <Info warn>{loc.multivault.single}</Info>}
                {required === subset.length && <Info warn>{loc.multivault.unanimous}</Info>}
              </>
            )}
          </Block>
          <Block>
            <Title>{loc.multivault.try}</Title>
            {names.map((r, i) => (
              <Option key={r} title={r} on={votes.includes(i)} multiple select={() => setVotes(toggle(votes, i))} />
            ))}
            <Info emphasis>
              {loc.multivault.payments} · {votes.length >= payments ? loc.multivault.pass : loc.multivault.fail}
            </Info>
            {common && (
              <Info emphasis>
                {loc.multivault.admin} ·{' '}
                {votes.filter(i => subset.includes(i)).length >= required ? loc.multivault.pass : loc.multivault.fail}
              </Info>
            )}
          </Block>
          <Btn
            title={loc.multivault.review}
            primary
            disabled={payments > n || (common && required > subset.length)}
            onPress={() => run(review)}
          />
        </>
      )}
      {step === 3 && draft && (
        <>
          <Summary v={draft.v} />
          <Block>
            {draft.v.pay.roles.map((r, i) => (
              <Info key={r}>
                {r} → {draft.holders[i]}
              </Info>
            ))}
            {new Set(draft.holders).size !== draft.holders.length && <Info warn>{loc.multivault.duplicateWarning}</Info>}
            {draft.record.formation && (
              <>
                <Title>
                  {loc.multivault.burn} · {money(emissionCost(draft.v, existing))}
                </Title>
                <Info>
                  {loc.multivault.issues} · {n + (existing ? 0 : 1)}
                </Info>
                <Info warn>{loc.multivault.stages}</Info>
                {existing && <Info warn>{loc.multivault.cede}</Info>}
              </>
            )}
            {previous && <Info warn>{loc.multivault.migrateWarning}</Info>}
            {!common && <Info warn>{loc.multivault.keepCopy}</Info>}
            <Info>{loc.multivault.transferWarning}</Info>
            <Option title={loc.multivault.agree} on={confirmed} select={() => confirm(!confirmed)} multiple />
            <Btn
              title={previous ? loc._.continue : draft.record.formation ? loc.multivault.draft : loc.multivault.save}
              primary
              disabled={!confirmed}
              onPress={() => run(() => accept(draft.record))}
            />
          </Block>
        </>
      )}
      {step > (previous ? 1 : 0) && <Btn title={loc._.back} onPress={() => go(step - 1)} />}
    </>
  );
}
