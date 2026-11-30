/**
 * The address of a wallet a site will see, when it is not its first one: a row
 * that says which address answers and opens a sheet with the wallet's receive
 * addresses. Deriving them can take seconds, so it only happens when the sheet
 * opens.
 */
import React, { useEffect, useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { NeuraiAddressEntry } from '../class/wallets/abstract-neurai-wallet';
import type { ConnectAddress } from '../hooks/useConnectAddress';
import loc from '../loc';
import { addressChoices, type ConnectWallet } from '../screen/connect/logic';
import { AddressRow } from './addresses/AddressRow';
import { ConnectNoticeCard } from './ConnectUI';
import Icon from './Icon';
import NeuraiLoader from './NeuraiLoader';
import { SettingsCard, SettingsRow, useSettingsPalette } from './settings/SettingsUI';

/** Lets the sheet paint its loader before deriving keys, which holds the JS thread. */
const PAINT_MS = 50;

interface ConnectAddressSheetProps {
  wallet: ConnectWallet;
  selected: string | undefined;
  onPick: (entry: NeuraiAddressEntry) => void;
  onClose: () => void;
}

export const ConnectAddressSheet: React.FC<ConnectAddressSheetProps> = ({ wallet, selected, onPick, onClose }) => {
  const p = useSettingsPalette();
  const insets = useSafeAreaInsets();
  const [entries, setEntries] = useState<NeuraiAddressEntry[] | undefined>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      wallet
        .loadAddresses()
        .then(() => {
          if (!cancelled) setEntries(addressChoices(wallet.getAddressEntries()));
        })
        .catch((error: unknown) => {
          console.warn('[neurai-connect] could not list the addresses', error);
          if (!cancelled) setFailed(true);
        });
    }, PAINT_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [wallet]);

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel={loc._.close} />
        <View
          style={[styles.sheet, { backgroundColor: p.ground, paddingBottom: insets.bottom + 16 }]}
          accessibilityViewIsModal
          testID="ConnectAddressSheet"
        >
          <View style={[styles.grabber, { backgroundColor: p.mutedOnCard }]} />
          <View style={styles.head}>
            <View style={styles.titles}>
              <Text style={[styles.title, { color: p.ink }]} accessibilityRole="header">
                {loc.connect.address_choose}
              </Text>
              <Text style={[styles.walletName, { color: p.muted }]} numberOfLines={1}>
                {wallet.getLabel()}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={loc._.close}
              hitSlop={6}
              style={({ pressed }) => [styles.close, { backgroundColor: p.card }, pressed && styles.pressed]}
              testID="ConnectAddressSheetClose"
            >
              <Icon name="close" type="material" size={22} color={p.ink} />
            </Pressable>
          </View>
          <Text style={[styles.hint, { color: p.muted }]}>{loc.connect.address_choose_hint}</Text>
          {failed ? (
            <ConnectNoticeCard tone="danger" text={loc.connect.address_failed} />
          ) : (
            <SettingsCard style={styles.card}>
              {entries === undefined ? (
                <NeuraiLoader label={loc.addresses.loading} style={styles.loader} />
              ) : (
                <FlatList
                  data={entries}
                  extraData={selected}
                  style={styles.list}
                  showsVerticalScrollIndicator={false}
                  keyExtractor={entry => entry.address}
                  initialNumToRender={20}
                  accessibilityRole="radiogroup"
                  renderItem={({ item, index }) => (
                    <AddressRow
                      address={item.address}
                      index={item.index}
                      used={wallet.isAddressUsed(item.address)}
                      selected={item.address === selected}
                      onPress={() => onPick(item)}
                      divider={index > 0}
                    />
                  )}
                />
              )}
            </SettingsCard>
          )}
        </View>
      </View>
    </Modal>
  );
};

/** The row that opens the sheet; nothing for a wallet whose address is fixed. */
export const ConnectAddressPicker: React.FC<{ wallet: ConnectWallet; choice: ConnectAddress; disabled?: boolean }> = ({
  wallet,
  choice,
  disabled,
}) => {
  const [open, setOpen] = useState(false);
  if (!choice.canChoose) return null;
  return (
    <>
      <SettingsRow
        divider
        icon="list"
        title={loc.connect.address_choose}
        value={choice.pickedIndex === undefined ? loc.connect.address_main : `#${choice.pickedIndex}`}
        onPress={() => setOpen(true)}
        disabled={disabled}
        testID="ConnectAddressChoose"
      />
      {open && (
        <ConnectAddressSheet
          wallet={wallet}
          selected={choice.address}
          onPick={entry => {
            choice.pick(entry);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
};

const styles = StyleSheet.create({
  pressed: { opacity: 0.6 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.5)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '85%', borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 16, paddingTop: 8, rowGap: 14 },
  grabber: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, opacity: 0.4 },
  head: { flexDirection: 'row', alignItems: 'center', columnGap: 12, paddingHorizontal: 4 },
  titles: { flex: 1, rowGap: 2 },
  title: { fontSize: 18, fontWeight: '700' },
  walletName: { fontSize: 13, fontWeight: '600' },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  hint: { fontSize: 13, lineHeight: 18, marginHorizontal: 4 },
  // No taller than the sheet: past that the list scrolls inside the card.
  card: { flexShrink: 1, overflow: 'hidden' },
  list: { flexGrow: 0 },
  loader: { paddingVertical: 36 },
});
