import React from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import type { Snapshot } from '../../../blue_modules/neurai/multivault/records';
import type { TWallet } from '../../../class/wallets/types';
import { SettingsBadge, useSettingsPalette } from '../../../components/settings/SettingsUI';
import { satsToXna } from '../../../blue_modules/neurai/amounts';
import loc from '../../../loc';
import { Block, Btn, Info, Option, Title, money } from './UI';

export function VaultBalance({ state, hidden, refresh }: { state?: Snapshot; hidden: boolean; refresh: () => void }) {
  const p = useSettingsPalette();
  if (!state) return <Btn title={loc.multivault.verify} primary onPress={refresh} />;
  return (
    <Block>
      <View style={styles.balance}>
        <Text style={[styles.muted, { color: p.mutedOnCard }]}>{loc.multivault.balance}</Text>
        <Text style={[styles.funds, { color: p.ink }]} selectable>
          {hidden ? '•••• XNA' : money(state.funds)}
        </Text>
      </View>
      {Object.entries(state.assets).map(([name, value]) => (
        <View key={name} style={styles.line}>
          <Text style={[styles.asset, { color: p.ink }]}>{name}</Text>
          <Text style={[styles.value, { color: p.ink }]}>{hidden ? '••••' : satsToXna(value)}</Text>
        </View>
      ))}
      {state.reserve !== undefined && (
        <View style={[styles.line, styles.reserve, { borderColor: p.divider }]}>
          <Text style={[styles.muted, styles.asset, { color: p.mutedOnCard }]}>{loc.multivault.reserve}</Text>
          <Text style={[styles.value, { color: p.ink }]}>{hidden ? '•••• XNA' : money(state.reserve)}</Text>
        </View>
      )}
      <Btn title={loc.multivault.refresh} onPress={refresh} />
    </Block>
  );
}

interface ParticipantsProps {
  wallet: TWallet;
  state: Snapshot;
  checked: boolean;
  confirm: (checked: boolean) => void;
}

export function VaultParticipants({ wallet, state, checked, confirm }: ParticipantsProps) {
  const p = useSettingsPalette();
  const duplicate = new Set(state.roles.map(c => c.address)).size !== state.roles.length;
  return (
    <Block>
      <Title>{loc.multivault.participants}</Title>
      {!state.rootMatches && <Info warn>{loc.multivault.moved}</Info>}
      {state.unavailable.length > 0 && (
        <Info warn>
          {loc.multivault.unavailable} · {state.unavailable.join(', ')}
        </Info>
      )}
      {state.roles.map(coin => (
        <View key={coin.asset} style={[styles.person, { borderColor: p.divider }]}>
          <View style={styles.line}>
            <Text selectable style={[styles.asset, { color: p.ink }]}>
              {coin.asset}
            </Text>
            {wallet.weOwnAddress(coin.address) && <SettingsBadge label={loc.multivault.mine} />}
          </View>
          <Text selectable style={[styles.address, { color: p.mutedOnCard }]}>
            {coin.address}
          </Text>
        </View>
      ))}
      {duplicate && <Info warn>{loc.multivault.duplicateWarning}</Info>}
      <Info warn>{loc.multivault.compare}</Info>
      <Option multiple title={loc.multivault.agree} on={checked} select={() => confirm(!checked)} />
    </Block>
  );
}

const styles = StyleSheet.create({
  balance: { gap: 3 },
  muted: { fontSize: 14, fontWeight: '500' },
  funds: { fontSize: 25, fontWeight: '700', letterSpacing: -0.6, fontVariant: ['tabular-nums'] },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  reserve: { borderTopWidth: 1, paddingTop: 12 },
  asset: { flex: 1, fontSize: 14, fontWeight: '600' },
  value: { fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'], flexShrink: 1 },
  person: { gap: 5, borderTopWidth: StyleSheet.hairlineWidth * 2, paddingTop: 12 },
  address: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 13, lineHeight: 19 },
});
