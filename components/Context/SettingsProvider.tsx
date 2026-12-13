import React, { createContext, useCallback, useEffect, useMemo, useState } from 'react';
import DefaultPreference from 'react-native-default-preference';
import { isReadClipboardAllowed, setReadClipboardAllowed } from '../../blue_modules/clipboard';
import { getPreferredCurrency, GROUP_IO_BLUEWALLET, initCurrencyDaemon, setPreferredCurrency } from '../../blue_modules/currency';
import { saveLanguage, STORAGE_KEY } from '../../loc';
import { FiatUnit, FiatUnitType } from '../../models/fiatUnit';
import {
  getEnabled as getIsDeviceQuickActionsEnabled,
  setEnabled as setIsDeviceQuickActionsEnabled,
} from '../../hooks/useDeviceQuickActions';
import { getIsHandOffUseEnabled, setIsHandOffUseEnabled } from '../HandOffComponent';
import { setSingleAddressForAll } from '../../blue_modules/neurai/addressPolicy';
import { XnaUnit } from '../../models/xnaUnits';
import { TotalWalletsBalanceKey, TotalWalletsBalancePreferredUnit } from '../TotalWalletsBalance';
import {
  BLOCK_EXPLORERS,
  BlockExplorer,
  getBlockExplorerUrl,
  getTestnetBlockExplorerUrl,
  normalizeUrl,
  saveBlockExplorer,
  saveTestnetBlockExplorer,
} from '../../models/blockExplorer';
import { isBalanceDisplayAllowed, setBalanceDisplayAllowed } from '../../hooks/useWidgetCommunication';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { NeuraiNetwork } from '../../blue_modules/neurai/networkConfig';
import { DEFAULT_SELECTED_NETWORK, NETWORKS } from '../../blue_modules/neurai/networkSelection';

export const setTotalBalanceViewEnabledStorage = async (value: boolean): Promise<void> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    await DefaultPreference.set(TotalWalletsBalanceKey, value ? 'true' : 'false');
    console.debug('setTotalBalanceViewEnabledStorage value:', value);
  } catch (e) {
    console.error('Error setting TotalBalanceViewEnabled:', e);
  }
};

export const getIsTotalBalanceViewEnabled = async (): Promise<boolean> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    const isEnabledValue = (await DefaultPreference.get(TotalWalletsBalanceKey)) ?? 'true';
    console.debug('getIsTotalBalanceViewEnabled', isEnabledValue);
    return isEnabledValue === 'true';
  } catch (e) {
    console.error('Error getting TotalBalanceViewEnabled:', e);
    return true;
  }
};

export const setTotalBalancePreferredUnitStorageFunc = async (unit: XnaUnit): Promise<void> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    await DefaultPreference.set(TotalWalletsBalancePreferredUnit, unit);
  } catch (e) {
    console.error('Error setting TotalBalancePreferredUnit:', e);
  }
};

export const getTotalBalancePreferredUnit = async (): Promise<XnaUnit> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    const unit = (await DefaultPreference.get(TotalWalletsBalancePreferredUnit)) as XnaUnit | null;
    return unit ?? XnaUnit.XNA;
  } catch (e) {
    console.error('Error getting TotalBalancePreferredUnit:', e);
    return XnaUnit.XNA;
  }
};

const PQ_ADDRESS_REUSE_KEY = 'PQ_ADDRESS_REUSE';

export const getIsPQAddressReuseEnabled = async (): Promise<boolean> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    const value = await DefaultPreference.get(PQ_ADDRESS_REUSE_KEY);
    return value !== 'false';
  } catch (e) {
    console.error('Error getting PQAddressReuse:', e);
    return true;
  }
};

export const setIsPQAddressReuseEnabledStorageFunc = async (value: boolean): Promise<void> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    await DefaultPreference.set(PQ_ADDRESS_REUSE_KEY, value ? 'true' : 'false');
  } catch (e) {
    console.error('Error setting PQAddressReuse:', e);
  }
};

const SINGLE_ADDRESS_KEY = 'SINGLE_ADDRESS';

/** Legacy and ECDSA wallets use only their first address (off by default). */
export const getIsSingleAddressEnabled = async (): Promise<boolean> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    return (await DefaultPreference.get(SINGLE_ADDRESS_KEY)) === 'true';
  } catch (e) {
    console.error('Error getting SingleAddress:', e);
    return false;
  }
};

export const setIsSingleAddressEnabledStorageFunc = async (value: boolean): Promise<void> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    await DefaultPreference.set(SINGLE_ADDRESS_KEY, value ? 'true' : 'false');
  } catch (e) {
    console.error('Error setting SingleAddress:', e);
  }
};

export type ThemeMode = 'system' | 'light' | 'dark';

const THEME_MODE_KEY = 'THEME_MODE';

export const getThemeMode = async (): Promise<ThemeMode> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    const value = await DefaultPreference.get(THEME_MODE_KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch (e) {
    console.error('Error getting ThemeMode:', e);
    return 'system';
  }
};

export const setThemeModeStorageFunc = async (value: ThemeMode): Promise<void> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    await DefaultPreference.set(THEME_MODE_KEY, value);
  } catch (e) {
    console.error('Error setting ThemeMode:', e);
  }
};

// Home-screen network switcher. The pick persists so the app reopens where it
// was left; the unseen flags persist because the receipt that lights them can
// land while the app is closed.
const SELECTED_NETWORK_KEY = 'SELECTED_NETWORK';
const UNSEEN_NETWORKS_KEY = 'UNSEEN_NETWORKS';

export type UnseenNetworks = Record<NeuraiNetwork, boolean>;

const NO_UNSEEN: UnseenNetworks = { mainnet: false, testnet: false };

export const getSelectedNetwork = async (): Promise<NeuraiNetwork> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    const value = await DefaultPreference.get(SELECTED_NETWORK_KEY);
    return value === 'testnet' ? 'testnet' : DEFAULT_SELECTED_NETWORK;
  } catch (e) {
    console.error('Error getting SelectedNetwork:', e);
    return DEFAULT_SELECTED_NETWORK;
  }
};

export const setSelectedNetworkStorageFunc = async (value: NeuraiNetwork): Promise<void> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    await DefaultPreference.set(SELECTED_NETWORK_KEY, value);
  } catch (e) {
    console.error('Error setting SelectedNetwork:', e);
  }
};

export const getUnseenNetworks = async (): Promise<UnseenNetworks> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    const raw = await DefaultPreference.get(UNSEEN_NETWORKS_KEY);
    const flagged = String(raw ?? '').split(',');
    return { mainnet: flagged.includes('mainnet'), testnet: flagged.includes('testnet') };
  } catch (e) {
    console.error('Error getting UnseenNetworks:', e);
    return { ...NO_UNSEEN };
  }
};

export const setUnseenNetworksStorageFunc = async (value: UnseenNetworks): Promise<void> => {
  try {
    await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
    await DefaultPreference.set(UNSEEN_NETWORKS_KEY, NETWORKS.filter(n => value[n]).join(','));
  } catch (e) {
    console.error('Error setting UnseenNetworks:', e);
  }
};

interface SettingsContextType {
  preferredFiatCurrency: FiatUnitType;
  setPreferredFiatCurrencyStorage: (currency: FiatUnitType) => Promise<void>;
  language: string;
  setLanguageStorage: (language: string) => Promise<void>;
  isHandOffUseEnabled: boolean;
  setIsHandOffUseEnabledAsyncStorage: (value: boolean) => Promise<void>;
  isPrivacyBlurEnabled: boolean;
  setIsPrivacyBlurEnabled: (value: boolean) => void;
  isWidgetBalanceDisplayAllowed: boolean;
  setIsWidgetBalanceDisplayAllowedStorage: (value: boolean) => Promise<void>;
  isClipboardGetContentEnabled: boolean;
  setIsClipboardGetContentEnabledStorage: (value: boolean) => Promise<void>;
  isQuickActionsEnabled: boolean;
  setIsQuickActionsEnabledStorage: (value: boolean) => Promise<void>;
  isTotalBalanceEnabled: boolean;
  setIsTotalBalanceEnabledStorage: (value: boolean) => Promise<void>;
  totalBalancePreferredUnit: XnaUnit;
  setTotalBalancePreferredUnitStorage: (unit: XnaUnit) => Promise<void>;
  selectedBlockExplorer: BlockExplorer;
  setBlockExplorerStorage: (explorer: BlockExplorer) => Promise<boolean>;
  selectedTestnetBlockExplorer: BlockExplorer;
  setTestnetBlockExplorerStorage: (explorer: BlockExplorer) => Promise<boolean>;
  isPQAddressReuseEnabled: boolean;
  setIsPQAddressReuseEnabledStorage: (value: boolean) => Promise<void>;
  /** Every Legacy and ECDSA wallet uses only its first address. */
  isSingleAddressEnabled: boolean;
  setIsSingleAddressEnabledStorage: (value: boolean) => Promise<void>;
  themeMode: ThemeMode;
  setThemeModeStorage: (value: ThemeMode) => Promise<void>;
  /** Home screen lists every visible wallet's transactions together instead of the focused card's. */
  /** Network the home screen shows. Persisted; see useNetworkSelection for the effective value. */
  selectedNetwork: NeuraiNetwork;
  /** Switches the home screen and clears that network's unseen flag: looking at it is seeing it. */
  setSelectedNetworkStorage: (network: NeuraiNetwork) => Promise<void>;
  /** Networks that received coins while not being shown. */
  unseenNetworks: UnseenNetworks;
  /** No-op for the network currently shown. */
  markNetworkUnseen: (network: NeuraiNetwork) => Promise<void>;
}

const defaultSettingsContext: SettingsContextType = {
  preferredFiatCurrency: FiatUnit.USD,
  setPreferredFiatCurrencyStorage: async () => {},
  language: 'en',
  setLanguageStorage: async () => {},
  isHandOffUseEnabled: false,
  setIsHandOffUseEnabledAsyncStorage: async () => {},
  isPrivacyBlurEnabled: true,
  setIsPrivacyBlurEnabled: () => {},
  isWidgetBalanceDisplayAllowed: true,
  setIsWidgetBalanceDisplayAllowedStorage: async () => {},
  isClipboardGetContentEnabled: true,
  setIsClipboardGetContentEnabledStorage: async () => {},
  isQuickActionsEnabled: true,
  setIsQuickActionsEnabledStorage: async () => {},
  isTotalBalanceEnabled: true,
  setIsTotalBalanceEnabledStorage: async () => {},
  totalBalancePreferredUnit: XnaUnit.XNA,
  setTotalBalancePreferredUnitStorage: async () => {},
  selectedBlockExplorer: BLOCK_EXPLORERS.default,
  setBlockExplorerStorage: async () => false,
  selectedTestnetBlockExplorer: BLOCK_EXPLORERS.testnet,
  setTestnetBlockExplorerStorage: async () => false,
  isPQAddressReuseEnabled: true,
  setIsPQAddressReuseEnabledStorage: async () => {},
  isSingleAddressEnabled: false,
  setIsSingleAddressEnabledStorage: async () => {},
  themeMode: 'system',
  setThemeModeStorage: async () => {},
  selectedNetwork: DEFAULT_SELECTED_NETWORK,
  setSelectedNetworkStorage: async () => {},
  unseenNetworks: NO_UNSEEN,
  markNetworkUnseen: async () => {},
};

export const SettingsContext = createContext<SettingsContextType>(defaultSettingsContext);

export const SettingsProvider: React.FC<{ children: React.ReactNode }> = React.memo(({ children }: { children: React.ReactNode }) => {
  const [preferredFiatCurrency, setPreferredFiatCurrencyState] = useState<FiatUnitType>(FiatUnit.USD);
  const [language, setLanguage] = useState<string>('en');
  const [isHandOffUseEnabled, setIsHandOffUseEnabledState] = useState<boolean>(false);
  const [isPrivacyBlurEnabled, setIsPrivacyBlurEnabled] = useState<boolean>(true);
  const [isWidgetBalanceDisplayAllowed, setIsWidgetBalanceDisplayAllowed] = useState<boolean>(true);
  const [isClipboardGetContentEnabled, setIsClipboardGetContentEnabled] = useState<boolean>(true);
  const [isQuickActionsEnabled, setIsQuickActionsEnabled] = useState<boolean>(true);
  const [isTotalBalanceEnabled, setIsTotalBalanceEnabled] = useState<boolean>(true);
  const [totalBalancePreferredUnit, setTotalBalancePreferredUnit] = useState<XnaUnit>(XnaUnit.XNA);
  const [selectedBlockExplorer, setSelectedBlockExplorer] = useState<BlockExplorer>(BLOCK_EXPLORERS.default);
  const [selectedTestnetBlockExplorer, setSelectedTestnetBlockExplorer] = useState<BlockExplorer>(BLOCK_EXPLORERS.testnet);
  const [isPQAddressReuseEnabled, setIsPQAddressReuseEnabled] = useState<boolean>(true);
  const [isSingleAddressEnabled, setIsSingleAddressEnabled] = useState<boolean>(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>('system');
  const [selectedNetwork, setSelectedNetwork] = useState<NeuraiNetwork>(DEFAULT_SELECTED_NETWORK);
  const [unseenNetworks, setUnseenNetworks] = useState<UnseenNetworks>(NO_UNSEEN);

  useEffect(() => {
    const loadSettings = async () => {
      try {
        await DefaultPreference.setName(GROUP_IO_BLUEWALLET);
      } catch (e) {
        console.error('Error setting preference name:', e);
      }

      const promises: Promise<void>[] = [
        getIsHandOffUseEnabled().then(handOff => {
          setIsHandOffUseEnabledState(handOff);
        }),
        AsyncStorage.getItem(STORAGE_KEY).then(lang => {
          setLanguage(lang ?? 'en');
        }),
        isBalanceDisplayAllowed().then(balanceDisplayAllowed => {
          setIsWidgetBalanceDisplayAllowed(balanceDisplayAllowed);
        }),
        isReadClipboardAllowed().then(clipboardEnabled => {
          setIsClipboardGetContentEnabled(clipboardEnabled);
        }),
        getIsDeviceQuickActionsEnabled().then(quickActionsEnabled => {
          setIsQuickActionsEnabled(quickActionsEnabled);
        }),
        getIsTotalBalanceViewEnabled().then(totalBalanceEnabled => {
          setIsTotalBalanceEnabled(totalBalanceEnabled);
        }),
        getTotalBalancePreferredUnit().then(preferredUnit => {
          setTotalBalancePreferredUnit(preferredUnit);
        }),
        getBlockExplorerUrl().then(url => {
          const predefinedExplorer = Object.values(BLOCK_EXPLORERS).find(explorer => normalizeUrl(explorer.url) === normalizeUrl(url));
          setSelectedBlockExplorer(predefinedExplorer ?? ({ key: 'custom', name: 'Custom', url } as BlockExplorer));
        }),
        getTestnetBlockExplorerUrl().then(url => {
          const predefinedExplorer = Object.values(BLOCK_EXPLORERS).find(explorer => normalizeUrl(explorer.url) === normalizeUrl(url));
          setSelectedTestnetBlockExplorer(predefinedExplorer ?? BLOCK_EXPLORERS.testnet);
        }),
        getIsPQAddressReuseEnabled().then(() => {
          // PQ address reuse is mandatory for now: always on regardless of any
          // previously stored value, and not user-editable (see GeneralSettings).
          setIsPQAddressReuseEnabled(true);
        }),
        getIsSingleAddressEnabled().then(enabled => {
          setSingleAddressForAll(enabled);
          setIsSingleAddressEnabled(enabled);
        }),
        getThemeMode().then(mode => {
          setThemeMode(mode);
        }),
        getSelectedNetwork().then(network => {
          setSelectedNetwork(network);
        }),
        getUnseenNetworks().then(unseen => {
          setUnseenNetworks(unseen);
        }),
      ];

      const results = await Promise.allSettled(promises);

      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          console.error(`Error loading setting ${index}:`, result.reason);
        }
      });
    };

    loadSettings();
  }, []);

  useEffect(() => {
    initCurrencyDaemon()
      .then(getPreferredCurrency)
      .then(currency => {
        console.debug('SettingsContext currency:', currency);
        setPreferredFiatCurrencyState(currency);
      })
      .catch(e => {
        console.error('Error initializing currency daemon or getting preferred currency:', e);
      });
  }, []);

  const setPreferredFiatCurrencyStorage = useCallback(async (currency: FiatUnitType): Promise<void> => {
    await setPreferredCurrency(currency);
    setPreferredFiatCurrencyState(currency);
  }, []);

  const setLanguageStorage = useCallback(async (newLanguage: string): Promise<void> => {
    try {
      await saveLanguage(newLanguage);
      setLanguage(newLanguage);
    } catch (e) {
      console.error('Error setting language:', e);
    }
  }, []);

  const setIsHandOffUseEnabledAsyncStorage = useCallback(async (value: boolean): Promise<void> => {
    try {
      console.debug('setIsHandOffUseEnabledAsyncStorage', value);
      await setIsHandOffUseEnabled(value);
      setIsHandOffUseEnabledState(value);
    } catch (e) {
      console.error('Error setting isHandOffUseEnabled:', e);
    }
  }, []);

  const setIsWidgetBalanceDisplayAllowedStorage = useCallback(async (value: boolean): Promise<void> => {
    try {
      await setBalanceDisplayAllowed(value);
      setIsWidgetBalanceDisplayAllowed(value);
    } catch (e) {
      console.error('Error setting isWidgetBalanceDisplayAllowed:', e);
    }
  }, []);

  const setIsClipboardGetContentEnabledStorage = useCallback(async (value: boolean): Promise<void> => {
    try {
      await setReadClipboardAllowed(value);
      setIsClipboardGetContentEnabled(value);
    } catch (e) {
      console.error('Error setting isClipboardGetContentEnabled:', e);
    }
  }, []);

  const setIsQuickActionsEnabledStorage = useCallback(async (value: boolean): Promise<void> => {
    try {
      await setIsDeviceQuickActionsEnabled(value);
      setIsQuickActionsEnabled(value);
    } catch (e) {
      console.error('Error setting isQuickActionsEnabled:', e);
    }
  }, []);
  const setIsTotalBalanceEnabledStorage = useCallback(async (value: boolean): Promise<void> => {
    try {
      await setTotalBalanceViewEnabledStorage(value);
      setIsTotalBalanceEnabled(value);
    } catch (e) {
      console.error('Error setting isTotalBalanceEnabled:', e);
    }
  }, []);

  const setTotalBalancePreferredUnitStorage = useCallback(async (unit: XnaUnit): Promise<void> => {
    try {
      await setTotalBalancePreferredUnitStorageFunc(unit);
      setTotalBalancePreferredUnit(unit);
    } catch (e) {
      console.error('Error setting totalBalancePreferredUnit:', e);
    }
  }, []);

  const setIsPQAddressReuseEnabledStorage = useCallback(async (value: boolean): Promise<void> => {
    try {
      await setIsPQAddressReuseEnabledStorageFunc(value);
      setIsPQAddressReuseEnabled(value);
    } catch (e) {
      console.error('Error setting isPQAddressReuseEnabled:', e);
    }
  }, []);

  const setIsSingleAddressEnabledStorage = useCallback(async (value: boolean): Promise<void> => {
    await setIsSingleAddressEnabledStorageFunc(value);
    setSingleAddressForAll(value);
    setIsSingleAddressEnabled(value);
  }, []);

  const setThemeModeStorage = useCallback(async (value: ThemeMode): Promise<void> => {
    try {
      await setThemeModeStorageFunc(value);
      setThemeMode(value);
    } catch (e) {
      console.error('Error setting themeMode:', e);
    }
  }, []);

  const setSelectedNetworkStorage = useCallback(async (network: NeuraiNetwork): Promise<void> => {
    try {
      setSelectedNetwork(network);
      // Functional update: a receipt can flag a network in the same tick the
      // user switches to it, and the switch must win.
      let cleared: UnseenNetworks | undefined;
      setUnseenNetworks(current => {
        if (!current[network]) return current;
        cleared = { ...current, [network]: false };
        return cleared;
      });
      await setSelectedNetworkStorageFunc(network);
      if (cleared) await setUnseenNetworksStorageFunc(cleared);
    } catch (e) {
      console.error('Error setting selectedNetwork:', e);
    }
  }, []);

  const markNetworkUnseen = useCallback(
    async (network: NeuraiNetwork): Promise<void> => {
      if (network === selectedNetwork) return;
      try {
        let flagged: UnseenNetworks | undefined;
        setUnseenNetworks(current => {
          if (current[network]) return current;
          flagged = { ...current, [network]: true };
          return flagged;
        });
        if (flagged) await setUnseenNetworksStorageFunc(flagged);
      } catch (e) {
        console.error('Error marking network unseen:', e);
      }
    },
    [selectedNetwork],
  );

  const setBlockExplorerStorage = useCallback(async (explorer: BlockExplorer): Promise<boolean> => {
    try {
      const success = await saveBlockExplorer(explorer.url);
      if (success) {
        setSelectedBlockExplorer(explorer);
      }
      return success;
    } catch (e) {
      console.error('Error setting BlockExplorer:', e);
      return false;
    }
  }, []);

  const setTestnetBlockExplorerStorage = useCallback(async (explorer: BlockExplorer): Promise<boolean> => {
    try {
      const success = await saveTestnetBlockExplorer(explorer.url);
      if (success) {
        setSelectedTestnetBlockExplorer(explorer);
      }
      return success;
    } catch (e) {
      console.error('Error setting testnet BlockExplorer:', e);
      return false;
    }
  }, []);

  const value = useMemo(
    () => ({
      preferredFiatCurrency,
      setPreferredFiatCurrencyStorage,
      language,
      setLanguageStorage,
      isHandOffUseEnabled,
      setIsHandOffUseEnabledAsyncStorage,
      isPrivacyBlurEnabled,
      setIsPrivacyBlurEnabled,
      isWidgetBalanceDisplayAllowed,
      setIsWidgetBalanceDisplayAllowedStorage,
      isClipboardGetContentEnabled,
      setIsClipboardGetContentEnabledStorage,
      isQuickActionsEnabled,
      setIsQuickActionsEnabledStorage,
      isTotalBalanceEnabled,
      setIsTotalBalanceEnabledStorage,
      totalBalancePreferredUnit,
      setTotalBalancePreferredUnitStorage,
      selectedBlockExplorer,
      setBlockExplorerStorage,
      selectedTestnetBlockExplorer,
      setTestnetBlockExplorerStorage,
      isPQAddressReuseEnabled,
      setIsPQAddressReuseEnabledStorage,
      isSingleAddressEnabled,
      setIsSingleAddressEnabledStorage,
      themeMode,
      setThemeModeStorage,
      selectedNetwork,
      setSelectedNetworkStorage,
      unseenNetworks,
      markNetworkUnseen,
    }),
    [
      preferredFiatCurrency,
      setPreferredFiatCurrencyStorage,
      language,
      setLanguageStorage,
      isHandOffUseEnabled,
      setIsHandOffUseEnabledAsyncStorage,
      isPrivacyBlurEnabled,
      setIsPrivacyBlurEnabled,
      isWidgetBalanceDisplayAllowed,
      setIsWidgetBalanceDisplayAllowedStorage,
      isClipboardGetContentEnabled,
      setIsClipboardGetContentEnabledStorage,
      isQuickActionsEnabled,
      setIsQuickActionsEnabledStorage,
      isTotalBalanceEnabled,
      setIsTotalBalanceEnabledStorage,
      totalBalancePreferredUnit,
      setTotalBalancePreferredUnitStorage,
      selectedBlockExplorer,
      setBlockExplorerStorage,
      selectedTestnetBlockExplorer,
      setTestnetBlockExplorerStorage,
      isPQAddressReuseEnabled,
      setIsPQAddressReuseEnabledStorage,
      isSingleAddressEnabled,
      setIsSingleAddressEnabledStorage,
      themeMode,
      setThemeModeStorage,
      selectedNetwork,
      setSelectedNetworkStorage,
      unseenNetworks,
      markNetworkUnseen,
    ],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
});
