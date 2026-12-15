import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { formatCompactXna } from '../../blue_modules/neurai/amounts';
import { savedVaults } from '../../blue_modules/neurai/multivault/records';
import type { TWallet } from '../../class/wallets/types';
import { useExtendedNavigation } from '../../hooks/useExtendedNavigation';
import { useVaultActivity } from '../../hooks/useVaultActivity';
import loc from '../../loc';
import Icon from '../Icon';
import { useHomePalette } from './homeTheme';

interface Props {
  wallet: TWallet;
  active: boolean;
}

function SavedVaultCards({ wallet, active }: Props) {
  const p = useHomePalette();
  const { navigate } = useExtendedNavigation();
  const records = wallet.multiVaults;
  const entries = useMemo(() => savedVaults(records ?? []), [records]);
  const addresses = wallet.hideBalance ? [] : entries.filter(e => !e.record.formation).map(e => e.vault.pay.address);
  const { balances, results } = useVaultActivity(wallet, { enabled: active, addresses });

  return (
    <View style={styles.group} testID={'Vaults-' + wallet.getID()}>
      {entries.map(({ record, vault }, index) => {
        const { id, pay, root } = vault;
        const assets = root ?? pay.roles.join(' · ');
        const alias = record.label !== assets && record.label !== 'MultiVault ' + id.slice(0, 6) ? record.label : '';
        const quorum = pay.required + '/' + pay.roles.length;
        const funds = balances?.get(pay.address);
        const amount = wallet.hideBalance ? '••••' : funds !== undefined ? formatCompactXna(funds) : balances === null ? '—' : '…';
        const inbox = record.watchVotes && !record.formation ? results.get(record.code) : undefined;
        const alerts = inbox
          ? inbox.pending.length + inbox.votes.filter(v => v.plan.T <= inbox.height && wallet.weOwnAddress(v.back)).length
          : 0;
        const status = record.formation ? loc.multivault.pending : alerts ? loc.multivault.alerts + ' · ' + alerts : 'MultiVault';
        const name = [alias, assets, quorum, status, !record.formation && amount + ' XNA'].filter(Boolean).join(', ');
        return (
          <View key={id} style={styles.branch}>
            {index < entries.length - 1 && <View style={[styles.trunk, { borderColor: p.vaultLine }]} />}
            <View style={[styles.elbow, { borderColor: p.vaultLine }]} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={String(loc.formatString(loc.multivault.openVault, { name, wallet: wallet.getLabel() }))}
              testID={'VaultCard-' + id}
              onPress={() => navigate('AddWalletRoot', { screen: 'MultiVault', params: { walletID: wallet.getID(), vaultID: id } })}
              style={({ pressed }) => [styles.card, { backgroundColor: p.vaultBg, borderColor: p.vaultLine }, pressed && styles.pressed]}
            >
              <View style={[styles.icon, { backgroundColor: p.vaultTint }]}>
                <Icon name="groups" type="material" size={20} color={p.vaultInk} />
              </View>
              <View style={styles.details}>
                <View style={styles.line}>
                  <Text numberOfLines={alias ? 1 : 2} style={[styles.name, { color: p.ink }]}>
                    {alias || assets}
                  </Text>
                  <View style={[styles.badge, { backgroundColor: p.vaultTint }]}>
                    <Text style={[styles.quorum, { color: p.vaultInk }]}>{quorum}</Text>
                  </View>
                </View>
                {!!alias && (
                  <Text numberOfLines={2} style={[styles.caption, { color: p.muted }]}>
                    {assets}
                  </Text>
                )}
                <View style={styles.line}>
                  <Text
                    numberOfLines={1}
                    style={[styles.caption, styles.status, { color: record.formation ? p.pending : alerts ? p.accentText : p.vaultInk }]}
                  >
                    {status}
                  </Text>
                  {!record.formation && (
                    <Text numberOfLines={1} style={[styles.amount, { color: p.ink }]}>
                      {amount}
                      <Text style={[styles.caption, { color: p.muted }]}> XNA</Text>
                    </Text>
                  )}
                </View>
              </View>
            </Pressable>
          </View>
        );
      })}
      {entries.length !== records?.length && <Text style={[styles.caption, { color: p.pending }]}>{loc.multivault.vaultMissing}</Text>}
    </View>
  );
}

// Keep vaults out of the list of spendable personal wallets, including the
// network total, the wallet picker and wallet reordering.
export default function VaultCards(props: Props) {
  const { wallet } = props;
  if (!wallet.multiVaults?.length || !wallet.canUseMultiVault()) return null;
  return <SavedVaultCards {...props} />;
}

const styles = StyleSheet.create({
  group: { alignSelf: 'stretch' },
  branch: { paddingStart: 28, paddingTop: 6 },
  trunk: { position: 'absolute', start: 14, top: 0, bottom: 0, borderStartWidth: 1.5 },
  elbow: {
    position: 'absolute',
    start: 14,
    width: 14,
    top: 0,
    bottom: '46%',
    borderStartWidth: 1.5,
    borderBottomWidth: 1.5,
    borderBottomStartRadius: 8,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    columnGap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 14,
    borderWidth: 1,
  },
  pressed: { opacity: 0.6 },
  icon: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  details: { flex: 1, rowGap: 3 },
  line: { flexDirection: 'row', alignItems: 'center', columnGap: 6 },
  name: { flex: 1, fontSize: 15, fontWeight: '600' },
  badge: { borderRadius: 8, paddingVertical: 2, paddingHorizontal: 7 },
  quorum: { fontSize: 12, fontWeight: '700' },
  caption: { fontSize: 12, fontWeight: '500' },
  status: { flex: 1 },
  amount: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
});
