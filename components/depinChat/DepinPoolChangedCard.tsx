/**
 * The DePIN server no longer presents the identity this wallet pinned: another
 * pool key, another pool address, or another mode (classic ↔ post-quantum).
 * Nothing is read or sent meanwhile. The card shows both fingerprints so the
 * user can compare them with what the operator publishes, and only an explicit
 * tap adopts the new one — exactly the identity shown here.
 */
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { DepinPoolPinMismatchError } from '../../blue_modules/neurai/depinPool';
import loc from '../../loc';
import Icon from '../Icon';
import { SettingsButton, useSettingsPalette } from '../settings/SettingsUI';

interface DepinPoolChangedCardProps {
  change: DepinPoolPinMismatchError;
  onTrust: () => Promise<void>;
  onOpenServer: () => void;
}

const DepinPoolChangedCard = ({ change, onTrust, onOpenServer }: DepinPoolChangedCardProps) => {
  const p = useSettingsPalette();
  const [busy, setBusy] = useState(false);
  const modeNote =
    change.seenMode && change.seenMode !== change.expectedMode
      ? change.seenMode === 'pq'
        ? loc.depin.pool_changed_to_pq
        : loc.depin.pool_changed_to_classic
      : null;

  const trust = () => {
    setBusy(true);
    onTrust()
      .catch(error => console.debug('DePINChat: trusting the new pool identity failed', error))
      .finally(() => setBusy(false));
  };

  return (
    <View
      style={[styles.card, { backgroundColor: p.warnBg, borderColor: p.warnBorder }]}
      accessibilityLiveRegion="polite"
      testID="DepinPoolChanged"
    >
      <View style={styles.head}>
        <View style={[styles.icon, { backgroundColor: p.warnIconBg }]}>
          <Icon name="gpp-maybe" type="material" size={20} color={p.accentText} />
        </View>
        <View style={styles.texts}>
          <Text style={[styles.title, { color: p.ink }]} accessibilityRole="header">
            {loc.depin.pool_changed_title}
          </Text>
          <Text style={[styles.desc, { color: p.muted }]}>{loc.depin.pool_changed_desc}</Text>
          {modeNote ? <Text style={[styles.desc, styles.strong, { color: p.ink }]}>{modeNote}</Text> : null}
        </View>
      </View>
      <View style={styles.rows}>
        <FingerprintRow label={loc.depin.pool_changed_pinned} value={change.expectedFingerprint} />
        <FingerprintRow label={loc.depin.pool_changed_seen} value={change.seenPin ? change.seenFingerprint : '—'} />
      </View>
      {change.seenPin ? (
        <SettingsButton
          title={loc.depin.pool_changed_trust}
          icon="verified-user"
          onPress={trust}
          loading={busy}
          testID="DepinTrustNewPool"
        />
      ) : (
        <Text style={[styles.desc, { color: p.muted }]}>{loc.depin.pool_changed_unknown}</Text>
      )}
      <SettingsButton
        title={loc.depin.server_change}
        icon="dns"
        variant="secondary"
        onPress={onOpenServer}
        testID="DepinPoolChangedServer"
      />
    </View>
  );
};

const FingerprintRow = ({ label, value }: { label: string; value: string }) => {
  const p = useSettingsPalette();
  return (
    <View style={styles.row}>
      <Text style={[styles.label, { color: p.muted }]}>{label}</Text>
      <Text style={[styles.value, { color: p.ink }]} selectable>
        {value}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  card: { borderRadius: 24, borderWidth: 1, padding: 16, rowGap: 14 },
  head: { flexDirection: 'row', alignItems: 'flex-start', columnGap: 12 },
  icon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  texts: { flex: 1, rowGap: 4 },
  title: { fontSize: 15, fontWeight: '700' },
  desc: { fontSize: 13, lineHeight: 19 },
  strong: { fontWeight: '600' },
  rows: { rowGap: 8 },
  row: { rowGap: 2 },
  label: { fontSize: 12 },
  value: { fontSize: 14, fontFamily: 'monospace' },
});

export default DepinPoolChangedCard;
