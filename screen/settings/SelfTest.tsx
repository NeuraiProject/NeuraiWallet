/**
 * Diagnostic screen.
 *
 * Runs a small battery of checks:
 *   1. Offline: HD and PQ testnet address derivation against a known mnemonic.
 *   2. Online: Reachability of the selected testnet backend.
 */
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { BlueText } from '../../BlueComponents';
import Button from '../../components/Button';
import { BlueSpacing20 } from '../../components/BlueSpacing';
import { SettingsCard, SettingsScrollView } from '../../components/platform';
import loc from '../../loc';
import { NeuraiHDWallet } from '../../class/wallets/neurai-hd-wallet';
import { NeuraiPQWallet } from '../../class/wallets/neurai-pq-wallet';
import { NeuraiECDSAWallet } from '../../class/wallets/neurai-ecdsa-wallet';
import { createDefaultBackend, loadOverrides } from '../../blue_modules/neurai';

const KNOWN_MNEMONIC = 'result pact model attract result puzzle final boss private educate luggage era';

type StepStatus = 'pending' | 'running' | 'ok' | 'fail';
interface Step {
  label: string;
  status: StepStatus;
  detail?: string;
}

const initialSteps: Step[] = [
  { label: 'HD testnet address derivation', status: 'pending' },
  { label: 'PQ testnet address derivation', status: 'pending' },
  { label: 'Server reachability (testnet, legacy)', status: 'pending' },
  { label: 'Server reachability (testnet, pq)', status: 'pending' },
  { label: 'Server tip height (testnet, legacy)', status: 'pending' },
  { label: 'ECDSA testnet address derivation', status: 'pending' },
];

function symbolFor(status: StepStatus): string {
  switch (status) {
    case 'pending':
      return '·';
    case 'running':
      return '…';
    case 'ok':
      return '✓';
    case 'fail':
      return '✗';
  }
}

const SelfTest: React.FC = () => {
  const [steps, setSteps] = useState<Step[]>(initialSteps);
  const [running, setRunning] = useState(false);

  const run = useCallback(async () => {
    setRunning(true);
    const next: Step[] = initialSteps.map(s => ({ ...s }));
    setSteps(next);

    const update = (i: number, status: StepStatus, detail?: string) => {
      next[i] = { ...next[i], status, detail };
      setSteps([...next]);
    };

    const runStep = async (i: number, fn: () => Promise<string | void>) => {
      update(i, 'running');
      try {
        const detail = await fn();
        update(i, 'ok', detail || undefined);
      } catch (e: any) {
        update(i, 'fail', e?.message ?? String(e));
      }
    };

    await runStep(0, async () => {
      const hd = NeuraiHDWallet.forNetwork('testnet', KNOWN_MNEMONIC);
      const addr = await hd.getReceiveAddressAsync();
      if (!addr.startsWith('t')) throw new Error(`expected 't' prefix, got '${addr}'`);
      return addr;
    });

    await runStep(1, async () => {
      const pq = NeuraiPQWallet.forNetwork('testnet', KNOWN_MNEMONIC);
      const addr = await pq.getReceiveAddressAsync();
      if (!addr.startsWith('tpq1z')) throw new Error(`expected 'tpq1z' prefix, got '${addr}'`);
      return addr;
    });

    const check = async (kind: 'legacy' | 'pq', readTip = false) => {
      await loadOverrides();
      const backend = createDefaultBackend('testnet', kind);
      try {
        if (readTip) {
          const height = await backend.getTipHeight();
          if (!Number.isFinite(height) || height <= 0) throw new Error(`bad tip height: ${height}`);
          return `height ${height}`;
        }
        if (!(await backend.ping())) throw new Error('ping returned false');
        return 'ok';
      } finally {
        backend.disconnect?.();
      }
    };
    await runStep(2, () => check('legacy'));
    await runStep(3, () => check('pq'));
    await runStep(4, () => check('legacy', true));

    await runStep(5, async () => {
      const ecdsa = NeuraiECDSAWallet.forNetwork('testnet', KNOWN_MNEMONIC);
      const addr = await ecdsa.getReceiveAddressAsync();
      if (!addr.startsWith('tnq1r')) throw new Error(`expected 'tnq1r' prefix, got '${addr}'`);
      return addr;
    });

    setRunning(false);
  }, []);

  return (
    <SettingsScrollView>
      <SettingsCard>
        <View style={styles.card}>
          <BlueText>Runs offline assertions and live checks against the selected testnet server.</BlueText>
          <BlueSpacing20 />
          {running ? <ActivityIndicator /> : <Button title={loc.settings.selfTest} onPress={run} />}
          <BlueSpacing20 />
          {steps.map((s, i) => (
            <View key={i} style={styles.row}>
              <BlueText>
                {symbolFor(s.status)} {s.label}
                {s.detail ? `  —  ${s.detail}` : ''}
              </BlueText>
            </View>
          ))}
        </View>
      </SettingsCard>
    </SettingsScrollView>
  );
};

const styles = StyleSheet.create({
  card: { padding: 16 },
  row: { paddingVertical: 4 },
});

export default SelfTest;
