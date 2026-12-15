import React, { useEffect, useState } from 'react';
import { Alert, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import dayjs from 'dayjs';
import type { TxDetails } from '../../../blue_modules/neurai/transactionDetails';
import type { TWallet } from '../../../class/wallets/types';
import Icon from '../../../components/Icon';
import { SettingsButton, SettingsCard, useSettingsPalette } from '../../../components/settings/SettingsUI';
import { useSettings } from '../../../hooks/context/useSettings';
import { getBlockExplorerUrlForWallet, isValidUrl, normalizeUrl } from '../../../models/blockExplorer';
import loc from '../../../loc';
import { money } from './UI';

interface Props {
  wallet: TWallet;
  txid: string;
  details?: TxDetails | null;
}

function confirmationText(count: number) {
  if (!count) return loc.transactions.status_pending;
  if (count === 1) return loc.transactions.status_confirmed_one;
  return String(loc.formatString(loc.transactions.status_confirmed, { count: count.toLocaleString() }));
}

export function VaultTransaction({ wallet, txid, details }: Props) {
  const p = useSettingsPalette();
  const { selectedBlockExplorer, selectedTestnetBlockExplorer } = useSettings();
  const explorer = normalizeUrl(getBlockExplorerUrlForWallet(wallet, selectedBlockExplorer.url, selectedTestnetBlockExplorer.url));
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  const count = details?.confirmations;
  const tone = count == null ? p.idle : count > 0 ? p.ok : { bg: p.badgeBg, fg: p.badgeText };
  const status =
    details === undefined
      ? loc.transactions.details_loading
      : count == null
        ? loc.transactions.details_unavailable
        : confirmationText(count);
  const open = () => {
    Linking.openURL(explorer + '/tx/' + txid).catch(() => Alert.alert(loc.multivault.last, loc.multivault.explorerError));
  };
  return (
    <SettingsCard style={styles.card} testID="VaultLastTransaction">
      <View style={styles.line}>
        <View style={[styles.icon, { backgroundColor: tone.bg }]}>
          <Icon name={count == null ? 'receipt-long' : count > 0 ? 'check-circle' : 'schedule'} size={23} type="material" color={tone.fg} />
        </View>
        <View style={styles.flex}>
          <Text style={[styles.title, { color: p.ink }]} accessibilityRole="header">
            {loc.multivault.last}
          </Text>
          <Text style={[styles.status, { color: tone.fg }]} accessibilityLiveRegion="polite">
            {status}
          </Text>
        </View>
      </View>
      {details?.time != null && (
        <View style={styles.line}>
          <Icon type="material" name="event" size={17} color={p.mutedOnCard} />
          <Text style={[styles.date, { color: p.mutedOnCard }]}>{dayjs.unix(details.time).format('LLL')}</Text>
        </View>
      )}
      {details && (details.blockHeight != null || details.feeSats != null) && (
        <View style={[styles.stats, { borderColor: p.divider }]}>
          {details.blockHeight != null && (
            <View style={styles.stat}>
              <Text style={[styles.label, { color: p.mutedOnCard }]}>{loc.transactions.details_block}</Text>
              <Text style={[styles.value, { color: p.ink }]}>{details.blockHeight.toLocaleString()}</Text>
            </View>
          )}
          {details.feeSats != null && (
            <View style={styles.stat}>
              <Text style={[styles.label, { color: p.mutedOnCard }]}>{loc.transactions.details_fee}</Text>
              <Text style={[styles.value, { color: p.ink }]}>{wallet.hideBalance ? '•••• XNA' : money(details.feeSats)}</Text>
            </View>
          )}
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={loc.transactions.details_copy_txid + ' ' + txid}
        testID="VaultCopyTransaction"
        onPress={() => {
          Clipboard.setString(txid);
          setCopied(true);
        }}
        style={({ pressed }) => [styles.line, styles.id, { backgroundColor: p.ground }, pressed && styles.pressed]}
      >
        <View style={styles.flex}>
          <Text style={[styles.label, { color: copied ? p.ok.fg : p.muted }]} accessibilityLiveRegion="polite">
            {copied ? loc.transactions.txid_copied : loc.transactions.txid}
          </Text>
          <Text style={[styles.hash, { color: p.ink }]}>{txid}</Text>
        </View>
        <Icon name={copied ? 'check' : 'content-copy'} color={copied ? p.ok.fg : p.muted} size={19} type="material" />
      </Pressable>
      {isValidUrl(explorer) && (
        <SettingsButton
          testID="VaultOpenExplorer"
          variant="secondary"
          title={loc.transactions.details_view_in_browser}
          icon="open-in-new"
          onPress={open}
        />
      )}
    </SettingsCard>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, rowGap: 13 },
  flex: { flex: 1 },
  line: { flexDirection: 'row', alignItems: 'center', columnGap: 10 },
  icon: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 17, fontWeight: '700' },
  status: { fontSize: 13, fontWeight: '500', marginTop: 3 },
  date: { fontSize: 14, flexShrink: 1 },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, borderTopWidth: 1, paddingTop: 12 },
  stat: { flexGrow: 1, flexBasis: 120, rowGap: 4 },
  label: { fontSize: 12, fontWeight: '500' },
  value: { fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'] },
  id: { borderRadius: 13, padding: 12 },
  hash: { fontSize: 12, lineHeight: 17, marginTop: 5, fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) },
  pressed: { opacity: 0.6 },
});
