import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import { Buffer } from 'buffer';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { encodeNeuraiPaymentUri, parseNeuraiPaymentUri } from '../../../class/neurai-uri-match';
import { useExtendedNavigation } from '../../../hooks/useExtendedNavigation';
import type { AddWalletStackParamList } from '../../../navigation/AddWalletStack';
import { useSettingsPalette } from '../../../components/settings/SettingsUI';
import { splitQRs } from '../../../blue_modules/bbqr/split';
import * as fs from '../../../blue_modules/fs';
import QRCode from '../../../components/QRCode';
import Icon from '../../../components/Icon';
import { satsToXna } from '../../../blue_modules/neurai/amounts';
import { MAX_PROPOSAL_CHARS } from '../../../blue_modules/neurai/multivault/proposals';
import type { Vault } from '../../../blue_modules/neurai/multivault/policy';
import loc from '../../../loc';

export const VaultScroll = React.createContext<React.RefObject<import('react-native').ScrollView | null> | null>(null);
export function useStartAtTop(page: string | number) {
  const ref = React.useContext(VaultScroll);
  useEffect(() => {
    ref?.current?.scrollTo({ y: 0, animated: false });
  }, [ref, page]);
}

export function errorText(error: unknown) {
  const msg = error instanceof Error ? error.message : String(error);
  if (msg.startsWith('Asset already exists: ')) return loc.multivault.taken + ' · ' + msg.slice('Asset already exists: '.length);
  if (msg.startsWith('Unavailable roles · ')) return msg.replace('Unavailable roles', loc.multivault.unavailable);
  if (msg.startsWith('Insufficient funds for all issues')) return loc.multivault.budgetError;
  if (msg.startsWith('Insufficient')) return loc.multivault.fundsError;
  if (msg.startsWith('Not enough blocks remaining')) return loc.multivault.tooLate;
  if (msg.startsWith('Expired or invalid voting period')) return loc.multivault.expired;
  if (msg.startsWith('Proposal too large for the chain')) return loc.multivault.publicSize;
  if (msg.startsWith('Proposal too large for this DePIN group')) return loc.multivault.chatSize;
  if (msg.startsWith('Role locked in another proposal')) return loc.multivault.busyRole;
  if (msg.startsWith('The proposal or owner addresses changed')) return loc.multivault.stale;
  if (msg.startsWith('Invalid owner token')) return loc.multivault.invalidOwner;
  if (msg.startsWith('Invalid root name')) return loc.multivault.invalidRoot;
  if (msg.startsWith('MultiVault requires')) return loc.multivault.wss;
  if (msg.startsWith('Wait for the previous')) return loc.multivault.wait;
  if (msg.startsWith('Root policy has changed')) return loc.multivault.moved;
  if (/^(Role holders have changed|Input spent or unconfirmed)/.test(msg)) return loc.multivault.stale;
  if (/^(Invalid address|Use a Neurai testnet address|Signers must use)/.test(msg)) return loc.multivault.signerAddress;
  if (/^(Invalid amount|Amount must|Enter an amount)/.test(msg)) return loc.multivault.invalidAmount;
  return msg;
}

export type Run = (task: () => Promise<void>) => void;
export const money = (sat: bigint) => satsToXna(sat) + ' XNA';
export const ratio = (n: number, total: number) => n + ' / ' + total;
export const short = (value: string) => value.slice(0, 9) + '…' + value.slice(-7);
export const scanValue = (value: string) => parseNeuraiPaymentUri(value)?.address ?? value.trim();
export function Block({ children }: { children: React.ReactNode }) {
  const p = useSettingsPalette();
  return <View style={[styles.block, { backgroundColor: p.card }]}>{children}</View>;
}
export function Title({ children }: { children: React.ReactNode }) {
  const p = useSettingsPalette();
  return (
    <Text accessibilityRole="header" style={[styles.title, { color: p.ink }]}>
      {children}
    </Text>
  );
}
export function Info({ children, warn, emphasis }: { children: React.ReactNode; warn?: boolean; emphasis?: boolean }) {
  const p = useSettingsPalette();
  return (
    <Text
      selectable
      style={[
        styles.info,
        { color: emphasis ? p.ink : p.muted },
        emphasis && styles.strong,
        warn && [styles.warn, { color: p.onText, backgroundColor: p.warnBg }],
      ]}
    >
      {children}
    </Text>
  );
}
export function Btn({
  title,
  onPress,
  primary,
  disabled,
  id,
}: {
  title: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
  id?: string;
}) {
  const p = useSettingsPalette();
  return (
    <Pressable
      testID={id}
      accessibilityRole="button"
      disabled={disabled}
      accessibilityState={{ disabled }}
      onPress={onPress}
      style={({ pressed }) => [styles.btn, { backgroundColor: primary ? p.button : p.accentSoft }, (disabled || pressed) && styles.dim]}
    >
      <Text style={[styles.buttonText, { color: primary ? p.onAccent : p.accentText }]}>{title}</Text>
    </Pressable>
  );
}
export function Option({
  title,
  sub,
  on,
  select,
  multiple = false,
}: {
  title: string;
  sub?: string;
  on: boolean;
  select: () => void;
  multiple?: boolean;
}) {
  const p = useSettingsPalette();
  return (
    <Pressable
      accessibilityRole={multiple ? 'checkbox' : 'radio'}
      accessibilityState={{ checked: on }}
      onPress={select}
      style={[styles.option, { borderColor: on ? p.accent : p.divider, backgroundColor: on ? p.selectedBg : p.card }]}
    >
      <Icon
        type="material"
        name={multiple ? (on ? 'check-box' : 'check-box-outline-blank') : on ? 'radio-button-checked' : 'radio-button-unchecked'}
        size={21}
        color={on ? p.accent : p.muted}
      />
      <View style={styles.flex}>
        <Text style={[styles.strong, { color: p.ink }]}>{title}</Text>
        {sub ? (
          <Text selectable={false} style={[styles.sub, { color: p.muted }]}>
            {sub}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
export function Field({
  title,
  value,
  set,
  scan,
  amount,
  large,
  placeholder,
}: {
  title: string;
  value: string;
  set: (value: string) => void;
  scan?: boolean;
  amount?: boolean;
  large?: boolean;
  placeholder?: string;
}) {
  const p = useSettingsPalette();
  const nav = useExtendedNavigation<NativeStackNavigationProp<AddWalletStackParamList>>();
  return (
    <View style={styles.field}>
      <Text style={[styles.sub, { color: p.muted }]}>{title}</Text>
      <View style={styles.row}>
        <TextInput
          value={value}
          onChangeText={text => set(scan && !large ? scanValue(text) : text)}
          placeholder={placeholder}
          placeholderTextColor={p.muted}
          keyboardType={amount ? 'decimal-pad' : 'default'}
          accessibilityLabel={title}
          style={[styles.fieldInput, { color: p.ink, borderColor: p.divider }, large && styles.large]}
          multiline={large}
          autoCorrect={false}
          maxLength={large ? MAX_PROPOSAL_CHARS : 130}
          autoCapitalize="none"
        />
        {scan ? (
          <Pressable
            style={styles.icon}
            accessibilityRole="button"
            accessibilityLabel={loc.multivault.scan}
            onPress={() =>
              nav.navigate('ScanQRCode', { showFileImportButton: true, onBarScanned: val => set(large ? val.trim() : scanValue(val)) })
            }
          >
            <Icon type="material" name="qr-code-scanner" size={24} color={p.accentText} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
export function Count({ title, n, set, min = 1, max }: { title: string; n: number; set: (n: number) => void; min?: number; max: number }) {
  const p = useSettingsPalette();
  return (
    <View style={styles.row}>
      <Text style={[styles.flex, styles.strong, { color: p.ink }]}>{title}</Text>
      <Btn title="−" onPress={() => set(n - 1)} disabled={n <= min} />
      <Text style={[styles.strong, { color: p.ink }]}>{n}</Text>
      <Btn title="+" disabled={n >= max} onPress={() => set(n + 1)} />
    </View>
  );
}
export const vaultFrames = (value: string) =>
  value.length <= 280 ? [value] : splitQRs(Buffer.from(value), 'U', { maxVersion: value.length > 4000 ? 16 : 13 }).parts;

export function TransferCode({ value, run, plain = false }: { value: string; run: Run; plain?: boolean }) {
  const { width } = useWindowDimensions();
  const [frame, setFrame] = useState(0);
  const [copied, setCopied] = useState(false);
  const frames = useMemo(() => vaultFrames(plain ? encodeNeuraiPaymentUri({ address: value }) : value), [plain, value]);
  useEffect(() => {
    if (frames.length === 1) return;
    const timer = setInterval(() => setFrame(i => (i + 1) % frames.length), 520);
    return () => clearInterval(timer);
  }, [frames]);
  return (
    <Block>
      <View style={styles.qr}>
        <QRCode
          size={Math.min(width - 102, 310)}
          value={frames[frame % frames.length]}
          ecl="M"
          isMenuAvailable={false}
          isLogoRendered={false}
        />
      </View>
      {frames.length > 1 && (
        <Info>
          {loc.multivault.frames} · {ratio((frame % frames.length) + 1, frames.length)}
        </Info>
      )}
      {frames.length > 12 && <Info>{loc.multivault.largeQr}</Info>}
      {plain ? <Info>{value}</Info> : null}
      <Btn
        title={copied ? loc._.copied : loc.multivault.copy}
        onPress={() => {
          Clipboard.setString(value);
          setCopied(true);
        }}
      />
      {!plain && (
        <Btn title={loc.multivault.file} onPress={() => run(() => fs.writeFileAndExport('MultiVault-' + Date.now() + '.txt', value))} />
      )}
    </Block>
  );
}
export function ImportCode({ title, run, accept }: { title: string; run: Run; accept: (data: string) => Promise<void> }) {
  const [text, set] = useState('');
  return (
    <Block>
      <Title>{title}</Title>
      <Field title={loc.multivault.paste} value={text} set={set} large scan />
      <Btn
        title={loc.multivault.readFile}
        onPress={() =>
          run(async () => {
            const { data } = await fs.showFilePickerAndReadFile();
            if (data) set(data.trim());
          })
        }
      />
      <Btn title={loc.multivault.review} disabled={!text.trim()} primary onPress={() => run(() => accept(text.trim()))} />
    </Block>
  );
}
export function Summary({ v }: { v: Vault }) {
  return (
    <Block>
      <Title>{v.root ?? loc.multivault.external}</Title>
      <Info emphasis>
        {loc.multivault.payments} · {ratio(v.pay.required, v.pay.roles.length)}
      </Info>
      <Info>{v.pay.roles.join(' · ')}</Info>
      <Info>{v.pay.address}</Info>
      {v.admin && (
        <>
          <Info emphasis>
            {loc.multivault.admin} · {ratio(v.admin.required, v.admin.roles.length)}
          </Info>
          <Info>{v.admin.roles.join(' · ')}</Info>
          <Info>{v.admin.address === v.pay.address ? loc.multivault.sameAddress : v.admin.address}</Info>
          {v.admin.required === 1 && <Info warn>{loc.multivault.single}</Info>}
          {v.admin.required === v.admin.roles.length && <Info warn>{loc.multivault.unanimous}</Info>}
        </>
      )}
      <Info emphasis>
        {loc.multivault.fingerprint} · {v.id.slice(0, 24).toUpperCase()}
      </Info>
    </Block>
  );
}
export function Busy() {
  const p = useSettingsPalette();
  return (
    <View style={[StyleSheet.absoluteFill, styles.busy, { backgroundColor: p.ground }]}>
      <ActivityIndicator size="large" color={p.accent} />
      <Info>{loc._.loading}</Info>
    </View>
  );
}
const styles = StyleSheet.create({
  flex: { flex: 1 },
  block: { padding: 16, borderRadius: 18, gap: 12 },
  title: { fontSize: 20, fontWeight: '700' },
  info: { fontSize: 15, lineHeight: 21 },
  strong: { fontWeight: '600', fontSize: 16 },
  sub: { fontSize: 13, lineHeight: 18 },
  warn: { padding: 12, borderRadius: 10 },
  btn: {
    paddingHorizontal: 15,
    paddingVertical: 13,
    minHeight: 46,
    minWidth: 44,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  buttonText: { fontSize: 15, fontWeight: '700', textAlign: 'center' },
  dim: { opacity: 0.5 },
  option: { padding: 12, flexDirection: 'row', borderRadius: 13, borderWidth: 1, gap: 10, alignItems: 'center' },
  field: { gap: 6 },
  fieldInput: { flex: 1, padding: 12, minHeight: 48, fontSize: 15, borderRadius: 12, borderWidth: 1 },
  large: { height: 120, textAlignVertical: 'top' },
  row: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  qr: { backgroundColor: 'white', padding: 12, alignSelf: 'center', borderRadius: 12 },
  busy: { alignItems: 'center', justifyContent: 'center', gap: 12, opacity: 0.96 },
});
