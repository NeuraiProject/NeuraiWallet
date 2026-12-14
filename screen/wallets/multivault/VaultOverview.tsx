import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import Svg, { Circle } from 'react-native-svg';
import type { Vault } from '../../../blue_modules/neurai/multivault/policy';
import type { TWallet } from '../../../class/wallets/types';
import Icon from '../../../components/Icon';
import { SettingsBadge, useSettingsPalette } from '../../../components/settings/SettingsUI';
import loc from '../../../loc';
import { Info, short } from './UI';

// Each segment represents one payment role. The lit segments show the
// threshold of the contract, independent of any proposal's signatures.
function Quorum({ v }: { v: Vault }) {
  const count = v.pay.roles.length;
  const arc = (2 * Math.PI * 35) / count;
  const quorum = v.pay.required + '/' + count;
  return (
    <View style={styles.dial} accessible accessibilityLabel={loc.multivault.payments + ' ' + quorum}>
      <Svg width={78} height={78} style={styles.ring}>
        {v.pay.roles.map((role, i) => (
          <Circle
            key={role}
            cx={39}
            cy={39}
            r={35}
            fill="none"
            strokeWidth={4.5}
            stroke={i < v.pay.required ? '#ff934d' : '#505764'}
            strokeDasharray={[arc - 5, 2 * Math.PI * 35]}
            rotation={-90 + (i * 360) / count + 4}
            origin="39, 39"
          />
        ))}
      </Svg>
      <Text style={styles.threshold} numberOfLines={1} adjustsFontSizeToFit>
        {quorum}
      </Text>
      <Text style={styles.dialLabel} numberOfLines={1} adjustsFontSizeToFit>
        {loc.multivault.payments}
      </Text>
    </View>
  );
}

interface HeaderProps {
  v: Vault;
  wallet?: TWallet;
  name?: string;
  pending?: boolean;
  onQR?: () => void;
}

export function VaultHeader({ v, wallet, name, pending, onQR }: HeaderProps) {
  const p = useSettingsPalette();
  const kind = !v.root ? loc.multivault.external : v.root.startsWith('&') ? loc.multivault.depin : loc.multivault.standard;
  const title = name || v.root || 'MultiVault';
  return (
    <View style={[styles.card, { backgroundColor: p.card }]} testID="VaultHeader">
      <View style={styles.hero}>
        <View style={styles.orbit} pointerEvents="none" />
        <View style={styles.orbitOuter} pointerEvents="none" />
        <View style={styles.row}>
          <View style={styles.flex}>
            <View style={styles.kind}>
              <Icon type="material" name="shield" color="#ffab70" size={16} />
              <Text style={styles.type}>P2AH · {kind}</Text>
            </View>
            <Text accessibilityRole="header" style={styles.title} selectable>
              {title}
            </Text>
            {!!v.root && title !== v.root && (
              <Text style={styles.rootName} selectable>
                {v.root}
              </Text>
            )}
          </View>
          <Quorum v={v} />
        </View>
        {wallet && (
          <View style={styles.wallet}>
            <Icon name="account-balance-wallet" type="material" size={15} color="#c6ccd6" />
            <Text style={styles.walletName} numberOfLines={1}>
              {wallet.getLabel()}
            </Text>
            <Text style={styles.walletID}>{short(wallet.getID())}</Text>
          </View>
        )}
      </View>
      <View style={[styles.row, styles.addressRow]}>
        <View style={styles.flex}>
          <View style={styles.addressTitle}>
            <Text style={[styles.label, { color: p.mutedOnCard }]}>{loc.multivault.contract}</Text>
            {pending && <SettingsBadge label={loc.multivault.pending} />}
          </View>
          <Text testID="VaultPaymentAddress" selectable style={[styles.value, { color: p.ink }]}>
            {v.pay.address}
          </Text>
        </View>
        {onQR && (
          <Pressable
            onPress={onQR}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={loc.multivault.contractQR}
            testID="VaultPaymentQR"
            style={({ pressed }) => [styles.qr, { backgroundColor: p.accentSoft }, pressed && styles.pressed]}
          >
            <View pointerEvents="none" style={styles.qrContent}>
              <Icon name="qr-code-2" type="material" size={27} color={p.accentText} />
              <Text style={[styles.qrText, { color: p.accentText }]}>QR</Text>
            </View>
          </Pressable>
        )}
      </View>
    </View>
  );
}

function RuleRow({ v, admin = false }: { v: Vault; admin?: boolean }) {
  const p = useSettingsPalette();
  const rule = admin ? v.admin : v.pay;
  if (!rule) return null;
  const shared = rule.address === v.pay.address;
  const roles = admin && rule.roles.length === v.pay.roles.length ? loc.multivault.allPayRoles : rule.roles.join(' · ');
  return (
    <View style={[styles.detail, { borderBottomColor: p.divider }]}>
      <View style={styles.row}>
        <Icon name={admin ? 'admin-panel-settings' : 'groups'} type="material" color={p.accentText} size={21} />
        <Text style={[styles.heading, styles.flex, { color: p.ink }]}>{admin ? loc.multivault.admin : loc.multivault.payments}</Text>
        <SettingsBadge label={rule.required + '/' + rule.roles.length} />
      </View>
      <Text selectable style={[styles.roles, { color: p.mutedOnCard }]}>
        {roles}
      </Text>
      {admin && (
        <View style={[styles.adminAddress, { backgroundColor: p.ground }]}>
          <Text style={[styles.label, { color: p.muted }]}>{shared ? loc.multivault.sameAddress : loc.multivault.adminAddress}</Text>
          {!shared && (
            <Text selectable style={[styles.value, { color: p.ink }]}>
              {rule.address}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

export function VaultRules({ v }: { v: Vault }) {
  const p = useSettingsPalette();
  const [copied, setCopied] = useState(false);
  const fingerprint = v.id.slice(0, 24).toUpperCase();
  useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timeout);
  }, [copied]);
  return (
    <View style={[styles.card, styles.rules, { backgroundColor: p.card }]} testID="VaultRules">
      <RuleRow v={v} />
      <RuleRow v={v} admin />
      <View style={styles.fingerprint}>
        <View style={styles.row}>
          <Icon name="fingerprint" type="material" color={p.accentText} size={21} />
          <Text style={[styles.heading, styles.flex, { color: p.ink }]}>{loc.multivault.fingerprint}</Text>
          <Pressable
            accessibilityRole="button"
            hitSlop={6}
            accessibilityLabel={copied ? loc._.copied : loc.multivault.copyFingerprint}
            onPress={() => {
              Clipboard.setString(fingerprint);
              setCopied(true);
            }}
            style={({ pressed }) => [styles.copy, { backgroundColor: copied ? p.ok.bg : p.ground }, pressed && styles.pressed]}
          >
            <Icon name={copied ? 'check' : 'content-copy'} type="material" size={19} color={copied ? p.ok.fg : p.muted} />
          </Pressable>
        </View>
        <Text style={[styles.value, styles.digest, { color: p.ink }]}>{fingerprint.match(/.{4}/g)?.join(' ')}</Text>
      </View>
      {v.admin && (v.admin.required === 1 || v.admin.required === v.admin.roles.length) && (
        <View style={styles.caution}>
          {v.admin.required === 1 && <Info warn>{loc.multivault.single}</Info>}
          {v.admin.required === v.admin.roles.length && <Info warn>{loc.multivault.unanimous}</Info>}
        </View>
      )}
    </View>
  );
}

// Descriptor previews share the identity and rules but cannot initiate deposits.
export function Summary({ v }: { v: Vault }) {
  return (
    <>
      <VaultHeader v={v} />
      <VaultRules v={v} />
    </>
  );
}

export type VaultTab = 'overview' | 'proposals' | 'settings';
export function VaultTabs({ tab, select, count }: { tab: VaultTab; select: (next: VaultTab) => void; count: number }) {
  const p = useSettingsPalette();
  const tabs: [VaultTab, string][] = [
    ['overview', loc.multivault.overview],
    ['proposals', loc.multivault.proposalTab],
    ['settings', loc.multivault.settingsTab],
  ];
  return (
    <View style={[styles.tabs, { borderColor: p.divider }]} accessibilityRole="tablist">
      {tabs.map(([key, label]) => {
        const on = key === tab;
        const text = key === 'proposals' && count ? label + ' · ' + count : label;
        return (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            testID={'VaultTab-' + key}
            onPress={() => select(key)}
            style={({ pressed }) => [styles.tab, { borderColor: on ? p.accent : 'transparent' }, pressed && styles.pressed]}
          >
            <Text style={[styles.tabLabel, { color: on ? p.accentText : p.muted }]}>{text}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function RemoveVault({ onPress }: { onPress: () => void }) {
  const p = useSettingsPalette();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.remove, pressed && styles.pressed]}>
      <Icon name="delete-outline" type="material" size={20} color={p.fail.fg} />
      <Text style={[styles.heading, { color: p.fail.fg }]}>{loc.multivault.remove}</Text>
    </Pressable>
  );
}

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });
const styles = StyleSheet.create({
  card: { borderRadius: 22, overflow: 'hidden' },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  hero: { backgroundColor: '#1e2531', paddingHorizontal: 18, paddingVertical: 16, overflow: 'hidden', gap: 13 },
  orbit: { position: 'absolute', right: -18, top: -20, width: 150, height: 150, borderRadius: 75, borderWidth: 1, borderColor: '#343d4a' },
  orbitOuter: {
    position: 'absolute',
    right: -45,
    top: -47,
    width: 204,
    height: 204,
    borderRadius: 102,
    borderWidth: 1,
    borderColor: '#2b3441',
  },
  kind: { flexDirection: 'row', alignItems: 'center', columnGap: 5 },
  type: {
    flexShrink: 1,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '700',
    color: '#ffb580',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  title: { marginTop: 5, fontSize: 24, letterSpacing: -0.4, fontWeight: '700', color: '#ffffff' },
  rootName: { color: '#d3dae2', fontSize: 14, marginTop: 3, fontWeight: '500' },
  wallet: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 11, borderTopColor: '#3c4653', borderTopWidth: 1 },
  walletName: { flex: 1, fontWeight: '500', color: '#e4e9f2', fontSize: 13 },
  walletID: { color: '#bac3d1', fontFamily: mono, fontSize: 11, flexShrink: 1 },
  dial: { width: 78, height: 78, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', top: 0, left: 0 },
  threshold: { fontWeight: '700', fontSize: 20, color: '#ffffff', maxWidth: 59, fontVariant: ['tabular-nums'] },
  dialLabel: { fontSize: 10, color: '#d3dae2', fontWeight: '500', maxWidth: 52 },
  addressRow: { paddingVertical: 15, paddingHorizontal: 17, columnGap: 14 },
  addressTitle: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  label: { fontSize: 13, fontWeight: '500' },
  value: { marginTop: 5, fontSize: 13, lineHeight: 19, fontFamily: mono },
  qr: { width: 54, minHeight: 58, alignItems: 'center', justifyContent: 'center', borderRadius: 15 },
  qrContent: { alignItems: 'center', gap: 2 },
  qrText: { fontSize: 11, fontWeight: '700' },
  rules: { paddingHorizontal: 16 },
  detail: { paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth * 2, gap: 6 },
  heading: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  roles: { fontSize: 13, lineHeight: 19 },
  adminAddress: { padding: 11, marginTop: 3, borderRadius: 12 },
  fingerprint: { paddingTop: 9, paddingBottom: 14 },
  digest: { letterSpacing: 0.3, fontWeight: '600' },
  caution: { paddingBottom: 14, gap: 6 },
  copy: { width: 34, height: 34, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  tabs: { flexDirection: 'row', borderBottomWidth: 1, marginTop: -8 },
  tab: {
    flexGrow: 1,
    flexShrink: 1,
    paddingVertical: 12,
    paddingHorizontal: 3,
    minHeight: 44,
    justifyContent: 'center',
    borderBottomWidth: 2,
  },
  tabLabel: { textAlign: 'center', fontSize: 14, fontWeight: '600' },
  remove: { flexDirection: 'row', gap: 7, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.55 },
});
