import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { RouteProp, useRoute } from '@react-navigation/native';

import {
  CHAIN_PARAMS,
  ELECTRUM_SERVERS,
  ElectrumBackend,
  NeuraiNetwork,
  chainFor,
  getElectrumUrlOverride,
  getWssUrlOverride,
  loadOverrides,
  parseElectrumEndpoint,
  setElectrumUrlOverride,
  setWssUrlOverride,
} from '../../blue_modules/neurai';
import { BlueFormLabel, BlueText } from '../../BlueComponents';
import presentAlert from '../../components/Alert';
import Button from '../../components/Button';
import { BlueSpacing20 } from '../../components/BlueSpacing';
import { SettingsSegmented } from '../../components/settings/SettingsUI';
import { useStorage } from '../../hooks/context/useStorage';
import { invalidateBackendStatus } from '../../hooks/useBackendStatus';
import { useTheme } from '../../components/themes';
import { useExtendedNavigation } from '../../hooks/useExtendedNavigation';
import loc from '../../loc';
import { DetailViewStackParamList } from '../../navigation/DetailViewStackParamList';

type RouteProps = RouteProp<DetailViewStackParamList, 'NeuraiBackendEdit'>;

const NeuraiBackendEdit: React.FC = () => {
  const { colors } = useTheme();
  const navigation = useExtendedNavigation();
  const route = useRoute<RouteProps>();
  const network: NeuraiNetwork = route.params?.network ?? 'mainnet';

  const { wallets } = useStorage();
  const chain = chainFor(network, 'legacy');
  const { defaultWssUrl: defaultUrl, expectedGenesisHash } = CHAIN_PARAMS[chain];
  const servers = ELECTRUM_SERVERS[network];
  const [service, setService] = useState<'wss' | 'electrum'>('wss');
  const [wssUrl, setWssUrl] = useState(defaultUrl);
  const [electrumUrl, setElectrumUrl] = useState(servers[0]);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const probe = useRef<ElectrumBackend | null>(null);
  const electrum = service === 'electrum';

  useEffect(() => {
    let cancelled = false;
    loadOverrides()
      .then(() => {
        if (cancelled) return;
        const endpoint = getElectrumUrlOverride(network);
        setService(endpoint ? 'electrum' : 'wss');
        setElectrumUrl(endpoint ?? servers[0]);
        setWssUrl(getWssUrlOverride(network) ?? defaultUrl);
        setLoaded(true);
      })
      .catch(error => {
        if (!cancelled) presentAlert({ message: String(error) });
      });
    return () => {
      cancelled = true;
      probe.current?.disconnect();
      probe.current = null;
    };
  }, [network, defaultUrl, servers]);

  const stylesHook = {
    root: { backgroundColor: colors.elevated, flex: 1 },
    inputBox: { borderColor: colors.formBorder, backgroundColor: colors.inputBackgroundColor },
    input: { color: colors.foregroundColor },
    hint: { color: colors.foregroundColor },
  };

  const onSave = async () => {
    Keyboard.dismiss();
    const url = (electrum ? electrumUrl : wssUrl).trim();
    if (electrum) {
      try {
        parseElectrumEndpoint(url);
      } catch {
        presentAlert({ message: loc.settings.neurai_electrum_invalid });
        return;
      }
    } else if (!/^wss:\/\/.+/i.test(url)) {
      presentAlert({ message: loc.settings.neurai_backend_edit_invalid });
      return;
    }
    setSaving(true);
    try {
      if (electrum) {
        const backend = new ElectrumBackend({ chain, url, expectedGenesisHash });
        probe.current = backend;
        try {
          await backend.getTipHeight();
          if (!(await backend.ping())) throw new Error('ping');
        } catch {
          if (probe.current === backend) presentAlert({ message: loc.settings.neurai_electrum_unreachable });
          return;
        } finally {
          backend.disconnect();
          probe.current = null;
        }
        await setElectrumUrlOverride(network, url);
      } else {
        await setWssUrlOverride(network, url === defaultUrl ? null : url);
        if (getElectrumUrlOverride(network)) await setElectrumUrlOverride(network, null);
      }
      invalidateBackendStatus();
      for (const wallet of wallets) {
        if (wallet.getNeuraiNetwork() !== network) continue;
        wallet.resetBackend();
        wallet.ensureBackendConnected().catch(() => {
          // A later wallet refresh retries only the newly selected server.
        });
      }
      navigation.goBack();
    } catch (error) {
      presentAlert({ message: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  };

  const onReset = () => {
    setService('wss');
    setWssUrl(defaultUrl);
    setElectrumUrl(servers[0]);
  };

  const networkLabel = network === 'mainnet' ? loc.wallets.neurai_network_mainnet : loc.wallets.neurai_network_testnet;

  return (
    <ScrollView contentContainerStyle={styles.scroll} style={stylesHook.root} keyboardShouldPersistTaps="handled">
      <BlueSpacing20 />
      <BlueFormLabel>{networkLabel}</BlueFormLabel>
      <SettingsSegmented<'wss' | 'electrum'>
        segments={[
          { value: 'wss', label: 'Wallet Services', icon: 'cloud', testID: 'NeuraiServiceWss' },
          { value: 'electrum', label: 'Electrum', icon: 'dns', testID: 'NeuraiServiceElectrum' },
        ]}
        value={service}
        onChange={value => {
          if (!saving && loaded) setService(value);
        }}
      />
      {electrum &&
        servers.map(url => (
          <Pressable
            key={url}
            accessibilityRole="radio"
            accessibilityState={{ checked: electrumUrl === url }}
            disabled={saving}
            onPress={() => setElectrumUrl(url)}
            style={styles.server}
          >
            <BlueText>
              {electrumUrl === url ? '● ' : '○ '}
              {url}
            </BlueText>
          </Pressable>
        ))}
      <View style={[styles.inputBox, stylesHook.inputBox]}>
        <TextInput
          testID="NeuraiBackendUrlInput"
          value={electrum ? electrumUrl : wssUrl}
          placeholder={electrum ? servers[0] : defaultUrl}
          placeholderTextColor="#81868e"
          autoCapitalize="none"
          autoCorrect={false}
          editable={loaded && !saving}
          onChangeText={electrum ? setElectrumUrl : setWssUrl}
          style={[styles.input, stylesHook.input]}
          underlineColorAndroid="transparent"
        />
      </View>

      <BlueSpacing20 />
      <Button
        testID="NeuraiBackendSave"
        title={saving && electrum ? loc.settings.network_status_checking : loc.settings.save}
        onPress={onSave}
        disabled={saving || !loaded}
      />
      <BlueSpacing20 />
      <Button testID="NeuraiBackendReset" title={loc.settings.neurai_backend_edit_reset} onPress={onReset} disabled={saving || !loaded} />

      <BlueSpacing20 />
      <BlueText style={[styles.hint, stylesHook.hint]}>
        {electrum ? loc.settings.neurai_electrum_hint : loc.formatString(loc.settings.neurai_backend_edit_hint, { defaultUrl })}
      </BlueText>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  scroll: { padding: 20 },
  server: { paddingVertical: 12 },
  inputBox: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 12, paddingVertical: 8, marginVertical: 12 },
  input: { paddingVertical: 4 },
  hint: { fontSize: 12, opacity: 0.6, marginTop: 8 },
});

export default NeuraiBackendEdit;
