import React, { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, ScrollView, StyleSheet, Text, View } from 'react-native';
import { isSeldonAddress } from '@neuraiproject/neurai-privacy';
import { setSensitiveClipboardString } from '../../blue_modules/clipboard';
import { satsToXna } from '../../blue_modules/neurai/amounts';
import {
  payoutScript,
  SELDON_FEES,
  supportsSeldon,
  terms,
  type Action,
  type Payment,
  type PrivacyWallet,
} from '../../blue_modules/neurai/privacy/wallet';
import { isNeuraiWallet } from '../../class/wallets/is-neurai-wallet';
import { useSettings } from '../../hooks/context/useSettings';
import { useStorage } from '../../hooks/context/useStorage';
import { unlockWithBiometrics, useBiometrics } from '../../hooks/useBiometrics';
import useScrollAboveKeyboard from '../../hooks/useScrollAboveKeyboard';
import { useSeldon, type SeldonWallet } from '../../hooks/useSeldon';
import loc from '../../loc';
import { appAlert } from '../AppDialog';
import Icon from '../Icon';
import QRCode from '../QRCode';
import { SettingsBadge, SettingsIconCircle, SettingsStatusLine, useSettingsPalette } from '../settings/SettingsUI';
import { PrivacyHostProvider } from './PrivacyHost';
import {
  ActionTabs,
  Card,
  Chip,
  ChipRow,
  ErrorBox,
  Field,
  Hint,
  InfoRow,
  Label,
  OutlineButton,
  PrimaryButton,
  StepSlider,
} from './PrivacyUI';
import { DisclosurePanel } from './DisclosurePanel';

const xna = (raw: string) => satsToXna(raw) + ' XNA';
const actionTitle = (action: Payment['action']) =>
  ({
    deposit: loc.privacy.action_deposit,
    send: loc.privacy.action_transfer,
    withdraw: loc.privacy.action_withdraw,
    funding: loc.privacy.review_funding,
  })[action];

function DepositSteps({ payment, pool }: { payment: Payment; pool: SeldonWallet }) {
  const p = useSettingsPalette();
  const first = payment.action === 'funding';
  const amount = xna(payment.deposit?.amount ?? payment.amount);
  const gross = xna(first ? payment.amount : String(BigInt(payment.amount) + BigInt(payment.fee)));
  const steps = [
    ...(first || payment.funding ? [loc.formatString(loc.privacy.step_funding, { amount: gross }), loc.privacy.step_wait] : []),
    loc.formatString(loc.privacy.step_authorize, { amount }),
    loc.privacy.step_confirm,
  ];
  const current = first ? (pool.pending ? 1 : 0) : steps.length - (pool.pending ? 1 : 2);
  const busy = pool.busy || (!!pool.pending && !['missing', 'failed', 'otherAccount'].includes(pool.progress));
  return (
    <View style={styles.steps} testID="PrivacyDepositSteps">
      <View style={styles.row}>
        <Text style={[styles.stepTitle, { color: p.ink }]}>{loc.privacy.tx_deposit}</Text>
        <SettingsBadge label={String(loc.formatString(loc.privacy.step_number, { step: current + 1, total: steps.length }))} />
      </View>
      {steps.map((label, index) => {
        const active = index === current;
        const done = index < current;
        const color = done ? p.ok.fg : active ? p.accentText : p.mutedOnCard;
        return (
          <View key={index} style={styles.row}>
            <View style={[styles.stepDot, { backgroundColor: done ? p.ok.bg : active ? p.accentSoft : p.ground }]}>
              {done ? (
                <Icon type="material" name="check" size={18} color={color} />
              ) : active && busy ? (
                <ActivityIndicator size="small" color={color} testID="PrivacyWaiting" />
              ) : (
                <Text style={[styles.stepIndex, { color }]}>{index + 1}</Text>
              )}
            </View>
            <Text style={[styles.stepLabel, active && styles.stepActive, { color }]}>{label}</Text>
          </View>
        );
      })}
    </View>
  );
}

function Waiting({ pool, payment }: { pool: SeldonWallet; payment: Payment }) {
  const p = useSettingsPalette();
  const text = {
    checking: loc.privacy.checking,
    waiting: payment.action === 'funding' ? loc.privacy.funding_wait : loc.privacy.sent,
    missing: loc.privacy.pending,
    offline: loc.privacy.poll_offline,
    unavailable: loc.privacy.funding_unavailable,
    building: loc.privacy.proving,
    failed: loc.privacy.proof_retry,
    otherAccount: loc.formatString(loc.privacy.other_account, { account: payment.account }),
  }[pool.progress];
  return (
    <View style={[styles.notice, { backgroundColor: p.accentSoft }]} accessibilityLiveRegion="polite" testID="PrivacyPending">
      <Icon name="schedule" type="material" size={22} color={p.accentText} />
      <Text style={[styles.noticeText, { color: p.accentText }]}>{text}</Text>
    </View>
  );
}

function Review({ pool, payment, close }: { pool: SeldonWallet; payment: Payment; close: () => void }) {
  const { isBiometricUseCapableAndEnabled } = useBiometrics();
  const publish = () => pool.publish(async () => !(await isBiometricUseCapableAndEnabled()) || (await unlockWithBiometrics()));
  const forget = () =>
    appAlert(loc.privacy.forget, loc.privacy.forget_warning, [
      { text: loc.privacy.cancel, style: 'cancel' },
      { text: loc.privacy.forget, style: 'destructive', onPress: () => pool.forget(close) },
    ]);
  const stop = () =>
    appAlert(loc.privacy.stop_deposit, loc.privacy.stop_hint, [
      { text: loc.privacy.cancel, style: 'cancel' },
      { text: loc.privacy.stop_deposit, onPress: () => pool.stopDeposit() },
    ]);
  const funding = payment.action === 'funding';
  const deposit = payment.action === 'deposit';
  const retry = !!pool.pending && pool.progress === 'missing';
  const canStop =
    !!pool.preview?.funding || (funding && !!pool.pending && ['unavailable', 'failed', 'otherAccount'].includes(pool.progress));
  const disabled = pool.busy || !pool.snapshot;
  return (
    <Card testID="PrivacyReview">
      {funding || deposit ? <DepositSteps pool={pool} payment={payment} /> : <Label>{actionTitle(payment.action)}</Label>}
      {pool.pending ? (
        <Waiting pool={pool} payment={payment} />
      ) : funding ? (
        <Hint>{loc.privacy.funding_hint}</Hint>
      ) : payment.funding ? (
        <Hint>{loc.privacy.funding_ready}</Hint>
      ) : null}
      {payment.deposit && (
        <>
          <InfoRow label={loc.privacy.tx_deposit} value={xna(payment.deposit.amount)} />
          <InfoRow label={loc.privacy.pool_fee} value={xna(payment.deposit.fee)} />
          <Label>{loc.privacy.review_funding}</Label>
        </>
      )}
      <InfoRow label={loc.privacy.account} value={String(payment.account)} />
      <InfoRow label={loc.privacy.amount} value={xna(payment.amount)} />
      <InfoRow label={funding ? loc.privacy.network_fee : deposit ? loc.privacy.pool_fee : loc.privacy.fee} value={xna(payment.fee)} />
      <InfoRow label={loc.privacy.total} value={xna(String(BigInt(payment.amount) + BigInt(payment.fee)))} divider />
      <InfoRow label={loc.privacy.recipient} value={payment.destination} mono />
      <InfoRow label="TXID" value={payment.txid} mono />
      <ChipRow>
        <Chip label={loc.privacy.copy_address} icon="content-copy" onPress={() => setSensitiveClipboardString(payment.destination)} />
        <Chip label={loc.privacy.copy_txid} onPress={() => setSensitiveClipboardString(payment.txid)} />
      </ChipRow>
      {(!pool.pending || retry) && (
        <PrimaryButton
          title={
            retry ? loc.privacy.retry : funding ? loc.privacy.approve_funding : deposit ? loc.privacy.approve_deposit : loc.privacy.publish
          }
          disabled={disabled}
          busy={pool.busy}
          onPress={publish}
          testID="PrivacyPublish"
        />
      )}
      {!!pool.pending && pool.progress === 'failed' && (
        <PrimaryButton title={loc.privacy.prepare_again} disabled={pool.busy} onPress={pool.refresh} />
      )}
      {canStop ? (
        <OutlineButton title={loc.privacy.stop_deposit} disabled={disabled} onPress={stop} />
      ) : retry ? (
        <OutlineButton title={loc.privacy.forget} onPress={forget} disabled={disabled} danger />
      ) : (
        !pool.pending && <OutlineButton title={loc.privacy.cancel} onPress={close} disabled={pool.busy} />
      )}
    </Card>
  );
}

function DepositDone({ payment, finish }: { payment: Payment; finish: () => void }) {
  const p = useSettingsPalette();
  return (
    <Card testID="PrivacyDepositDone">
      <View style={styles.row} accessibilityLiveRegion="polite">
        <Icon name="check-circle" type="material" size={28} color={p.ok.dot} />
        <Text style={[styles.stepTitle, { color: p.ok.fg }]}>{loc.privacy.deposit_done}</Text>
      </View>
      <InfoRow label={loc.privacy.tx_deposit} value={xna(payment.amount)} />
      <InfoRow label="TXID" value={payment.txid} mono />
      <Chip label={loc.privacy.copy_txid} onPress={() => setSensitiveClipboardString(payment.txid)} />
      <PrimaryButton title={loc.privacy.finish} onPress={finish} />
    </Card>
  );
}

function Operations({ pool, wallet }: { pool: SeldonWallet; wallet: PrivacyWallet }) {
  const { isPQAddressReuseEnabled } = useSettings();
  const legacy = wallet.walletKind === 'legacy';
  const [action, setAction] = useState<Action>(legacy ? 'send' : 'deposit');
  const [input, setInput] = useState('');
  const [fee, setFee] = useState(SELDON_FEES[0]);
  const [to, setTo] = useState('');
  const destination = action === 'deposit' ? pool.address : to.trim();
  let total = '';
  let valid = false;
  try {
    total = terms(input, fee).total;
  } catch {
    // An incomplete decimal is not yet a payment.
  }
  try {
    valid = action === 'withdraw' ? !!payoutScript(destination) : isSeldonAddress(destination);
  } catch {
    // Only eligible testnet outputs are accepted.
  }
  const enough = action === 'deposit' || !total || BigInt(total) <= BigInt(pool.snapshot?.balance.confirmed ?? '0');
  const ready = !!total && valid && enough && !!pool.snapshot && !pool.busy;
  const disabled = pool.busy || !pool.snapshot;
  return (
    <>
      <ActionTabs<Action>
        value={action}
        onChange={next => {
          setAction(next);
          setTo('');
        }}
        disabled={disabled}
        tabs={[
          ...(!legacy ? [{ key: 'deposit' as const, label: actionTitle('deposit'), icon: 'login' as const }] : []),
          { key: 'send', label: actionTitle('send'), icon: 'swap-horiz' },
          { key: 'withdraw', label: actionTitle('withdraw'), icon: 'logout' },
        ]}
      />
      <Card testID="PrivacyOperations">
        {legacy && <Hint>{loc.privacy.legacy}</Hint>}
        <Hint>
          {action === 'deposit' ? loc.privacy.deposit_hint : action === 'withdraw' ? loc.privacy.withdraw_hint : loc.privacy.send_hint}
        </Hint>
        {action !== 'deposit' && (
          <Field
            label={loc.privacy.recipient}
            value={to}
            onChangeText={setTo}
            editable={!disabled}
            placeholder={action === 'send' ? 'xsel534c4131…' : 'tnq1… / tpq1… / tnc1… / 2…'}
            mono
            testID="PrivacyRecipient"
            action={
              action === 'withdraw' && !legacy
                ? {
                    label: loc.privacy.my_address,
                    disabled,
                    onPress: () =>
                      pool.run(loc.privacy.my_address, loc.privacy.invalid_address, async () =>
                        setTo(await wallet.getStaticReceiveAddress()),
                      ),
                  }
                : undefined
            }
          />
        )}
        {!!to && !valid && <ErrorBox message={loc.privacy.invalid_address} />}
        <Field
          label={loc.privacy.amount}
          value={input}
          onChangeText={setInput}
          editable={!disabled}
          keyboardType="decimal-pad"
          suffix="XNA"
          testID="PrivacyAmount"
        />
        {!!input && !total && <ErrorBox message={loc.privacy.rule_invalid} />}
        <StepSlider
          label={loc.privacy.fee}
          levels={SELDON_FEES}
          value={fee}
          onChange={setFee}
          format={xna}
          formatStop={satsToXna}
          disabled={disabled}
        />
        {!!total && <InfoRow label={loc.privacy.total} value={xna(total)} />}
        {!enough && <ErrorBox message={loc.privacy.insufficient} />}
        <PrimaryButton
          title={loc.privacy.review}
          disabled={!ready}
          testID="PrivacyPrepare"
          onPress={() => pool.prepare({ action, input, fee, destination, reusePQ: isPQAddressReuseEnabled })}
        />
      </Card>
    </>
  );
}

function Address({ address }: { address: string }) {
  const [width, setWidth] = useState(0);
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState(false);
  const p = useSettingsPalette();
  return (
    <Card testID="PrivacyAddressCard">
      <Label>{loc.privacy.private_address}</Label>
      <Text style={[styles.code, { color: p.ink }]} numberOfLines={1} ellipsizeMode="middle" testID="PrivacyAddress">
        {address}
      </Text>
      <ChipRow>
        <Chip
          label={copied ? loc.privacy.copied : loc.privacy.copy}
          icon="content-copy"
          onPress={() => setSensitiveClipboardString(address).then(() => setCopied(true))}
        />
        <Chip label={show ? loc.privacy.hide_qr : loc.privacy.show_qr} icon="qr-code-2" onPress={() => setShow(!show)} />
      </ChipRow>
      {show && (
        <View style={styles.qr} onLayout={e => setWidth(Math.min(420, Math.floor(e.nativeEvent.layout.width - 24)))}>
          {width > 0 && <QRCode value={address} size={width} isLogoRendered={false} ecl="L" isMenuAvailable={false} />}
        </View>
      )}
      <Hint>{loc.privacy.address_hint}</Hint>
    </Card>
  );
}

function Session({ wallet, account, close }: { wallet: PrivacyWallet; account: number; close: () => void }) {
  const pool = useSeldon(wallet, account);
  const p = useSettingsPalette();
  const [area, setArea] = useState<'pay' | 'address' | 'activity' | 'review'>('pay');
  const [limit, setLimit] = useState(20);
  const [txid, setTxid] = useState('');
  const keyboard = useScrollAboveKeyboard(true);
  const payment = pool.preview ?? pool.pending;
  const snap = pool.snapshot;
  const status = pool.phase || (snap ? loc.privacy.block + ' ' + snap.tip.height : loc.privacy.badge_locked);
  useEffect(() => {
    if (pool.error || payment?.txid || pool.completed) keyboard.scrollRef.current?.scrollTo({ y: 0 });
  }, [pool.error, payment?.txid, pool.pending?.txid, pool.completed, keyboard.scrollRef]);
  return (
    <ScrollView
      ref={keyboard.scrollRef}
      style={[styles.flex, { backgroundColor: p.ground, marginBottom: keyboard.bottomInset }]}
      contentContainerStyle={styles.content}
      onLayout={keyboard.onLayout}
      onScroll={keyboard.onScroll}
      keyboardShouldPersistTaps="handled"
    >
      <Card testID="PrivacyHero">
        <View style={styles.row}>
          <SettingsIconCircle icon="shield" />
          <Text style={[styles.title, { color: p.ink }]}>Seldon · {account}</Text>
          <SettingsBadge label="TEST" />
        </View>
        <SettingsStatusLine tone={pool.error ? 'fail' : snap ? 'ok' : 'idle'} text={status} busy={pool.busy} testID="PrivacyState" />
        {snap && <InfoRow label={loc.privacy.private_balance} value={xna(snap.balance.confirmed)} />}
        <ChipRow>
          {!!pool.address && !pool.preview && (
            <Chip label={loc.privacy.refresh} icon="refresh" disabled={pool.busy} onPress={pool.refresh} />
          )}
          <Chip label={loc.privacy.lock} icon="lock" onPress={close} />
        </ChipRow>
        {!!pool.error && <ErrorBox message={pool.error} />}
      </Card>
      {!!pool.address && (
        <>
          {(!pool.preview || area !== 'pay') && (
            <ChipRow>
              <Chip label={loc.privacy.operations} active={area === 'pay'} disabled={pool.busy} onPress={() => setArea('pay')} />
              <Chip label={loc.privacy.area_address} active={area === 'address'} disabled={pool.busy} onPress={() => setArea('address')} />
              <Chip label={loc.privacy.activity} active={area === 'activity'} disabled={pool.busy} onPress={() => setArea('activity')} />
              <Chip label={loc.privacy.disclosures} active={area === 'review'} disabled={pool.busy} onPress={() => setArea('review')} />
            </ChipRow>
          )}
          {area !== 'pay' && (pool.preview || pool.completed) && (
            <PrimaryButton title={pool.completed ? loc.privacy.deposit_done : loc.privacy.approve_deposit} onPress={() => setArea('pay')} />
          )}
          {area === 'address' && <Address address={pool.address} />}
          {area === 'pay' &&
            (payment ? (
              <Review pool={pool} payment={payment} close={close} />
            ) : pool.completed ? (
              <DepositDone payment={pool.completed} finish={pool.finish} />
            ) : (
              <Operations pool={pool} wallet={wallet} />
            ))}
          {area === 'activity' && snap && (
            <>
              {!snap.receipts.length && <Hint>{loc.privacy.activity_empty}</Hint>}
              {snap.receipts.slice(0, limit).map((r, i) => (
                <Card key={r.txid + i}>
                  <InfoRow label={r.spent_by ? loc.privacy.spent : loc.privacy.available} value={xna(r.amount)} />
                  <InfoRow label={loc.privacy.confirmations} value={String(r.confirmations)} />
                  <InfoRow label="TXID" value={r.txid} mono />
                  {!!r.spent_by && <InfoRow label={loc.privacy.spent + ' · TXID'} value={r.spent_by} mono />}
                  <ChipRow>
                    <Chip label={loc.privacy.copy_txid} onPress={() => setSensitiveClipboardString(r.txid)} />
                    {!!r.spent_by && (
                      <Chip
                        label={loc.privacy.check_spend}
                        onPress={() => {
                          setTxid(r.spent_by);
                          setArea('review');
                          keyboard.scrollRef.current?.scrollTo({ y: 0 });
                        }}
                      />
                    )}
                  </ChipRow>
                </Card>
              ))}
              {limit < snap.receipts.length && <OutlineButton title={loc.privacy.more} onPress={() => setLimit(limit + 20)} />}
            </>
          )}
          {area === 'review' && <DisclosurePanel pool={pool} initialTxid={txid} />}
        </>
      )}
    </ScrollView>
  );
}

export default function PrivacySection({ walletID, hidden = false }: { walletID: string; hidden?: boolean }) {
  const { wallets } = useStorage();
  const found = wallets.find(w => w.getID() === walletID);
  const [opened, setOpened] = useState(false);
  const [index, setIndex] = useState('0');
  const p = useSettingsPalette();
  useEffect(() => {
    if (hidden) setOpened(false);
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background') setOpened(false);
    });
    return () => sub.remove();
  }, [hidden]);
  if (hidden || !isNeuraiWallet(found) || !supportsSeldon(found)) return null;
  if (opened)
    return (
      <PrivacyHostProvider key={walletID}>
        <Session wallet={found} account={Number(index)} close={() => setOpened(false)} />
      </PrivacyHostProvider>
    );
  return (
    <ScrollView
      style={[styles.flex, { backgroundColor: p.ground }]}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <Card>
        <View style={styles.row}>
          <SettingsIconCircle icon="shield" />
          <Text style={[styles.title, { color: p.ink }]}>Seldon v1</Text>
          <SettingsBadge label="TEST" />
        </View>
        <Hint>{loc.privacy.test_warning}</Hint>
        <Field label={loc.privacy.account} value={index} onChangeText={setIndex} keyboardType="number-pad" labelRight="0 – 63" />
        <Hint>{loc.privacy.account_hint}</Hint>
        <PrimaryButton
          title={loc.privacy.open_wallet}
          disabled={!/^(0|[1-9]\d?)$/.test(index) || Number(index) > 63}
          onPress={() => setOpened(true)}
          testID="PrivacyOpen"
        />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: 16, rowGap: 14, paddingBottom: 36 },
  row: { flexDirection: 'row', alignItems: 'center', columnGap: 12 },
  title: { flex: 1, fontSize: 20, fontWeight: '700' },
  steps: { rowGap: 9 },
  stepTitle: { flex: 1, fontSize: 17, fontWeight: '700' },
  stepDot: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  stepIndex: { fontSize: 13, fontWeight: '700' },
  stepLabel: { flex: 1, fontSize: 14, lineHeight: 19 },
  stepActive: { fontWeight: '700' },
  notice: { flexDirection: 'row', columnGap: 10, padding: 12, borderRadius: 12, alignItems: 'center' },
  noticeText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: '500' },
  code: { fontFamily: 'monospace', fontSize: 13 },
  qr: { alignItems: 'center', backgroundColor: '#ffffff', padding: 12, borderRadius: 16 },
});
