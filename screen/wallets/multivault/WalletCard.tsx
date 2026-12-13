import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { TWallet } from '../../../class/wallets/types';
import { isGroupRoot, isOwner, roleRoot } from '../../../blue_modules/neurai/multivault/policy';
import Icon from '../../../components/Icon';
import { SettingsSearchField, useSettingsPalette } from '../../../components/settings/SettingsUI';
import loc from '../../../loc';
import { Block, Info, money, short } from './UI';

type Pick =
  | { kind: 'root'; selected?: string; select: (token: string) => void }
  | { kind: 'role'; select: (token: string) => void }
  | { kind: 'owner'; selected: string[]; select: (token: string) => void };

function matches(name: string, pick: Pick) {
  switch (pick.kind) {
    case 'root':
      return isGroupRoot(name.slice(0, -1));
    case 'role':
      return !!roleRoot(name);
    case 'owner':
      return !pick.selected.includes(name);
  }
}

// The wallet cache is a display aid. Issuance, discovery and signing all
// recheck the selected tokens and funding inputs against the chain.
export function WalletCard({ wallet, pick, compact = false }: { wallet: TWallet; pick?: Pick; compact?: boolean }) {
  const p = useSettingsPalette();
  const [expanded, expand] = useState(false);
  const [query, setQuery] = useState('');
  const [revision, refresh] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'stale'>('loading');
  useEffect(() => {
    let active = true;
    setStatus('loading');
    Promise.allSettled([wallet.fetchBalance(), wallet.refreshHeldAssets()]).then(results => {
      if (active) setStatus(results.every(r => r.status === 'fulfilled') ? 'ready' : 'stale');
    });
    return () => {
      active = false;
    };
  }, [wallet, revision]);

  const hidden = wallet.hideBalance;
  const balance = wallet.getBalance();
  const silent = 'getSilentBalance' in wallet ? wallet.getSilentBalance() : 0n;
  const rows = wallet
    .getHeldAssetsCached()
    .map(asset => {
      const owner = asset.type === 'owner' && isOwner(asset.name);
      const selectable = owner && !!pick && matches(asset.name, pick);
      const selected = pick?.kind === 'root' && pick.selected === asset.name;
      return { ...asset, owner, selectable, selected, rank: selectable ? 0 : owner ? 1 : 2 };
    })
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  const visible = expanded ? rows.filter(r => r.name.toUpperCase().includes(query.trim().toUpperCase())) : rows.slice(0, 3);
  const hint =
    pick?.kind === 'owner' ? loc.multivault.ownTokens : pick?.kind === 'root' ? loc.multivault.ownRoots : loc.multivault.ownRoles;
  return (
    <Block>
      <View style={styles.row}>
        <View style={styles.grow}>
          <Text style={[styles.name, { color: p.ink }]}>{wallet.getLabel()}</Text>
          <Text style={{ color: p.muted }}>
            {wallet.walletKind === 'legacy' ? 'HD' : wallet.walletKind.toUpperCase()} · {short(wallet.getID())}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={loc.multivault.updateBalance}
          onPress={() => refresh(i => i + 1)}
          disabled={status === 'loading'}
          style={[styles.refresh, { backgroundColor: p.accentSoft }]}
        >
          {status === 'loading' ? (
            <ActivityIndicator color={p.accentText} />
          ) : (
            <Icon type="material" name="refresh" size={22} color={p.accentText} />
          )}
        </Pressable>
      </View>
      <View style={styles.row}>
        <Text testID="MultiVaultWalletBalance" style={[styles.balance, styles.grow, { color: p.ink }]}>
          {hidden ? '•••• XNA' : money(balance)}
        </Text>
        <Text style={{ color: p.muted }}>
          {loc.assets.tab_assets} · {rows.length}
        </Text>
      </View>
      {!hidden && silent > 0n && (
        <Info>
          {loc.multivault.usable} · {money(balance - silent)}
        </Info>
      )}
      {status === 'stale' && <Info warn>{loc.multivault.lastKnown}</Info>}
      {!compact && rows.length > 0 && (
        <>
          {rows.some(r => r.selectable) && <Info>{hint}</Info>}
          {expanded && rows.length > 6 && <SettingsSearchField value={query} onChangeText={setQuery} placeholder={loc.assets.search} />}
          <View>
            {visible.map(row => (
              <Pressable
                key={row.name}
                testID={'MultiVaultAsset-' + row.name}
                disabled={!row.selectable}
                accessibilityRole={row.selectable ? 'button' : 'text'}
                accessibilityState={{ selected: row.selected }}
                onPress={() => {
                  if (row.selectable) pick?.select(row.name);
                }}
                style={({ pressed }) => [
                  styles.row,
                  styles.asset,
                  { borderColor: p.divider, backgroundColor: pressed || row.selected ? p.selectedBg : p.card },
                ]}
              >
                <Icon type="material" name={row.owner ? 'vpn-key' : 'layers'} color={row.owner ? p.accentText : p.muted} size={18} />
                <Text style={[styles.grow, styles.token, { color: row.selectable ? p.accentText : p.ink }]}>{row.name}</Text>
                <Text style={{ color: p.muted }}>{hidden ? '••••' : row.amount}</Text>
                {row.selectable && <Icon type="material" name={row.selected ? 'check' : 'chevron-right'} color={p.accentText} size={20} />}
              </Pressable>
            ))}
          </View>
          {rows.length > 3 && (
            <Pressable
              accessibilityRole="button"
              style={styles.more}
              onPress={() => {
                setQuery('');
                expand(!expanded);
              }}
            >
              <Text style={[styles.token, { color: p.accentText }]}>{expanded ? loc.multivault.collapse : loc.multivault.allAssets}</Text>
              <Icon type="material" name={expanded ? 'expand-less' : 'expand-more'} size={20} color={p.accentText} />
            </Pressable>
          )}
        </>
      )}
    </Block>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  grow: { flex: 1 },
  name: { fontSize: 17, fontWeight: '600', marginBottom: 3 },
  balance: { fontSize: 20, fontWeight: '700' },
  refresh: { alignItems: 'center', justifyContent: 'center', width: 44, height: 44, borderRadius: 22 },
  asset: { minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 7 },
  token: { fontSize: 15, fontWeight: '600' },
  more: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
});
