import React, { useEffect, useState } from 'react';
import { type Scan } from '@neuraiproject/neurai-privacy';
import { setSensitiveClipboardString } from '../../blue_modules/clipboard';
import { satsToXna } from '../../blue_modules/neurai/amounts';
import { privateReader, reviewAccount, verifyDisclosure } from '../../blue_modules/neurai/privacy/disclosure';
import { unlockWithBiometrics, useBiometrics } from '../../hooks/useBiometrics';
import { useScreenProtect } from '../../hooks/useScreenProtect';
import type { SeldonWallet } from '../../hooks/useSeldon';
import loc from '../../loc';
import { appAlert } from '../AppDialog';
import ScreenProtectionGate from '../ScreenProtectionGate';
import { SettingsStatusLine } from '../settings/SettingsUI';
import { Card, Chip, ChipRow, Field, Hint, InfoRow, Label, OutlineButton, PrimaryButton } from './PrivacyUI';

type Mode = 'proof' | 'verify' | 'keys' | 'reader';

function CopyResult({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <PrimaryButton
      title={copied ? loc.privacy.copied : loc.privacy.copy_result}
      onPress={() => setSensitiveClipboardString(value).then(() => setCopied(true))}
    />
  );
}

function ReviewForm({ pool }: { pool: SeldonWallet }) {
  const [url, setUrl] = useState('');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [key, setKey] = useState('');
  const [address, setAddress] = useState('');
  const [start, setStart] = useState('10');
  const [end, setEnd] = useState(String(pool.snapshot?.tip.height ?? ''));
  const [report, setReport] = useState<Scan | null>(null);
  const review = () =>
    appAlert(loc.privacy.reader, loc.formatString(loc.privacy.reader_confirm, { url }), [
      { text: loc.privacy.cancel, style: 'cancel' },
      {
        text: loc.privacy.get_report,
        onPress: () =>
          pool.run(loc.privacy.reader, loc.privacy.report_failed, async s => {
            setPassword('');
            setKey('');
            const rpc = privateReader({ url, user, password }, () => s.chain.closed);
            setReport(await reviewAccount(rpc, s.chain.rpc, key.trim(), address.trim(), Number(start), Number(end)));
          }),
      },
    ]);
  if (report)
    return (
      <>
        <InfoRow label={loc.privacy.period} value={`${report.startheight} – ${report.endheight}`} />
        <InfoRow label={loc.privacy.block} value={report.blockhash} mono />
        <InfoRow label={loc.privacy.events} value={String(report.events.length)} />
        {report.opening_balance !== undefined && (
          <InfoRow label={loc.privacy.opening_balance} value={satsToXna(report.opening_balance) + ' XNA'} />
        )}
        <InfoRow label={loc.privacy.credits} value={satsToXna(report.received_including_change) + ' XNA'} />
        {report.closing_balance !== undefined && (
          <InfoRow label={loc.privacy.closing_balance} value={satsToXna(report.closing_balance) + ' XNA'} />
        )}
        <Hint>{loc.privacy.report_hint}</Hint>
        <CopyResult value={JSON.stringify(report)} />
        <OutlineButton title={loc.privacy.close} onPress={() => setReport(null)} />
      </>
    );
  return (
    <>
      <Hint>{loc.privacy.reader_hint}</Hint>
      <Field label={loc.privacy.reader_url} value={url} onChangeText={setUrl} placeholder="https://192.168.1.2:8443" mono />
      <Field label={loc.privacy.user} value={user} onChangeText={setUser} />
      <Field label={loc.privacy.password} value={password} onChangeText={setPassword} secure />
      <Field label={loc.privacy.read_key} value={key} onChangeText={setKey} secure />
      <Field label={loc.privacy.expected_account} value={address} onChangeText={setAddress} mono />
      <Field label={loc.privacy.from_block} value={start} onChangeText={setStart} keyboardType="number-pad" />
      <Field label={loc.privacy.to_block} value={end} onChangeText={setEnd} keyboardType="number-pad" />
      <PrimaryButton
        title={loc.privacy.get_report}
        disabled={pool.busy || !url || !user || !password || !key || !address || !/^\d+$/.test(start) || !/^\d+$/.test(end)}
        onPress={review}
      />
    </>
  );
}

export function DisclosurePanel({ pool, initialTxid }: { pool: SeldonWallet; initialTxid: string }) {
  const { enableScreenProtect, isProtectionReady, isProtectionFailed } = useScreenProtect();
  const { isBiometricUseCapableAndEnabled } = useBiometrics();
  const [mode, setMode] = useState<Mode>('proof');
  const [txid, setTxid] = useState(initialTxid);
  const [proof, setProof] = useState('');
  const [expected, setExpected] = useState('');
  const [amount, setAmount] = useState('');
  const [valid, setValid] = useState<boolean | undefined>();
  const [copied, setCopied] = useState('');
  useEffect(() => {
    enableScreenProtect();
  }, [enableScreenProtect]);
  useEffect(() => {
    setValid(undefined);
  }, [proof, expected, amount, pool.snapshot]);
  useEffect(() => {
    if (mode === 'proof') setProof('');
  }, [mode, pool.snapshot]);
  const change = (next: Mode) => {
    setMode(next);
    setProof('');
    setValid(undefined);
    setCopied('');
  };
  const makeProof = () =>
    pool.run(loc.privacy.proof, loc.privacy.proof_failed, async s => {
      setProof('');
      const receipt = await pool.host.call('paymentProof', txid.trim(), pool.account);
      if (receipt.blockhash !== (await s.chain.rpc('getblockhash', [receipt.height]))) throw new Error('Orphaned payment');
      setProof(JSON.stringify(receipt));
    });
  const verify = () =>
    pool.run(loc.privacy.verify, loc.privacy.invalid_proof, async s => {
      setValid(undefined);
      if (!pool.snapshot) throw new Error('Missing snapshot');
      await s.chain.checkBranch(pool.snapshot.tip);
      setValid(await verifyDisclosure(pool.host, s.chain.rpc, proof, expected.trim(), amount));
    });
  const exportKey = (audit: boolean) => {
    const title = audit ? loc.privacy.audit_key : loc.privacy.view_key;
    appAlert(title, loc.privacy.key_warning, [
      { text: loc.privacy.cancel, style: 'cancel' },
      {
        text: loc.privacy.copy,
        onPress: () =>
          pool.run(title, loc.privacy.key_failed, async () => {
            if ((await isBiometricUseCapableAndEnabled()) && !(await unlockWithBiometrics())) return;
            const key = await pool.host.call(audit ? 'exportAuditKey' : 'exportViewKey', pool.account);
            await setSensitiveClipboardString(key);
            setCopied(title);
          }),
      },
    ]);
  };
  return (
    <ScreenProtectionGate ready={isProtectionReady} failed={isProtectionFailed} onRetry={enableScreenProtect}>
      <Card>
        <Label>{loc.privacy.disclosures} · MiCA</Label>
        <Hint>{loc.privacy.scope}</Hint>
        <ChipRow>
          <Chip label={loc.privacy.proof} active={mode === 'proof'} disabled={pool.busy} onPress={() => change('proof')} />
          <Chip label={loc.privacy.verify} active={mode === 'verify'} disabled={pool.busy} onPress={() => change('verify')} />
          <Chip label={loc.privacy.keys} active={mode === 'keys'} disabled={pool.busy} onPress={() => change('keys')} />
          <Chip label={loc.privacy.reader} active={mode === 'reader'} disabled={pool.busy} onPress={() => change('reader')} />
        </ChipRow>
        {mode === 'proof' && (
          <>
            <Hint>{loc.privacy.proof_hint}</Hint>
            <Field
              label="TXID"
              value={txid}
              editable={!pool.busy}
              onChangeText={value => {
                setTxid(value);
                setProof('');
              }}
              mono
            />
            <PrimaryButton
              title={loc.privacy.create_proof}
              disabled={!pool.snapshot || pool.busy || !/^[a-f0-9]{64}$/.test(txid.trim())}
              onPress={makeProof}
            />
            {!!proof && <CopyResult value={proof} />}
          </>
        )}
        {mode === 'verify' && (
          <>
            <Hint>{loc.privacy.verify_hint}</Hint>
            <Field label={loc.privacy.proof + ' (JSON)'} value={proof} editable={!pool.busy} onChangeText={setProof} mono />
            <Field label={loc.privacy.recipient} value={expected} editable={!pool.busy} onChangeText={setExpected} mono />
            <Field
              label={loc.privacy.amount}
              value={amount}
              editable={!pool.busy}
              onChangeText={setAmount}
              keyboardType="decimal-pad"
              suffix="XNA"
            />
            <PrimaryButton
              title={loc.privacy.verify}
              disabled={!pool.snapshot || pool.busy || !proof || !expected || !amount}
              onPress={verify}
            />
            {valid !== undefined && (
              <SettingsStatusLine tone={valid ? 'ok' : 'fail'} text={valid ? loc.privacy.valid_proof : loc.privacy.invalid_proof} />
            )}
          </>
        )}
        {mode === 'keys' && (
          <>
            <Hint>{loc.privacy.view_hint}</Hint>
            <OutlineButton title={loc.privacy.view_key} disabled={pool.busy} onPress={() => exportKey(false)} />
            <Hint>{loc.privacy.audit_hint}</Hint>
            <OutlineButton title={loc.privacy.audit_key} disabled={pool.busy} onPress={() => exportKey(true)} />
            {!!copied && (
              <Hint>
                {copied} · {loc.privacy.copied}
              </Hint>
            )}
          </>
        )}
        {mode === 'reader' && <ReviewForm pool={pool} />}
      </Card>
    </ScreenProtectionGate>
  );
}
