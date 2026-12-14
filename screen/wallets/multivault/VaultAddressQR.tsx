import React, { useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';

import Icon from '../../../components/Icon';
import QRCode from '../../../components/QRCode';
import { useSettingsPalette } from '../../../components/settings/SettingsUI';
import loc from '../../../loc';
import { Btn, Info } from './UI';

interface Props {
  address: string;
  name: string;
  checked: boolean;
  problem?: string;
  close: () => void;
}

// This is the public address already displayed in the header. Payment requests
// (xna: URIs) belong to the separate, verified receive flow.
export function VaultAddressQR({ address, name, checked, problem, close }: Props) {
  const p = useSettingsPalette();
  const { width, height } = useWindowDimensions();
  const size = Math.min(280, width - 104, Math.max(168, Math.floor(height * 0.42)));
  const [copied, setCopied] = useState(false);
  return (
    <Modal visible animationType="fade" transparent onRequestClose={close} testID="VaultAddressModal">
      <View style={styles.backdrop}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
        <View accessibilityViewIsModal style={[styles.card, { backgroundColor: p.card }]}>
          <View style={styles.header}>
            <View style={styles.heading}>
              <Text style={[styles.title, { color: p.ink }]} accessibilityRole="header">
                {loc.multivault.contract}
              </Text>
              <Text numberOfLines={2} style={[styles.name, { color: p.mutedOnCard }]}>
                Testnet · {name}
              </Text>
            </View>
            <Pressable
              testID="VaultAddressClose"
              onPress={close}
              accessibilityRole="button"
              accessibilityLabel={loc._.close}
              style={({ pressed }) => [styles.close, { backgroundColor: p.ground }, pressed && styles.pressed]}
            >
              <Icon type="material" name="close" size={22} color={p.ink} />
            </Pressable>
          </View>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.body}>
            {problem ? (
              <Info warn>{problem}</Info>
            ) : (
              <>
                {!checked && <Info warn>{loc.multivault.addressOnly}</Info>}
                <View style={styles.code}>
                  <QRCode value={address} size={size} isMenuAvailable={false} />
                </View>
                <Text selectable style={[styles.address, { color: p.ink }]}>
                  {address}
                </Text>
                <Btn
                  id="VaultCopyAddress"
                  title={copied ? loc._.copied : loc.multivault.copy}
                  onPress={() => {
                    Clipboard.setString(address);
                    setCopied(true);
                  }}
                />
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, padding: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.55)' },
  card: { width: '100%', maxWidth: 420, maxHeight: '92%', borderRadius: 24, padding: 18, gap: 12 },
  header: { flexDirection: 'row', alignItems: 'center', columnGap: 12 },
  heading: { flex: 1, rowGap: 3 },
  title: { fontSize: 19, fontWeight: '700' },
  name: { fontSize: 14, fontWeight: '500' },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
  scroll: { flexGrow: 0 },
  body: { gap: 14 },
  // QRCode includes one white module. Leave three more around a 280 pt contract QR.
  code: { padding: 18, alignSelf: 'center', backgroundColor: '#fff', borderRadius: 15 },
  address: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 14, lineHeight: 20, textAlign: 'center' },
});
