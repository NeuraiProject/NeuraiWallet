import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

import type { DepinChatIdentity } from '../blue_modules/neurai/depinChatIdentity';

const READY_STATE_PREFIX = 'depin_ready_';

interface UseDepinChatReadyStateParams {
  identity: DepinChatIdentity | null;
  /** The key others encrypt to is published (revealed pubkey, or registered reception key). */
  registered: boolean | null;
  serverInfo: { enabled?: boolean } | null;
}

/** Persists the most recent live readiness result per dedicated chat address. */
const useDepinChatReadyState = ({ identity, registered, serverInfo }: UseDepinChatReadyStateParams) => {
  const [lastKnownReady, setLastKnownReady] = useState<boolean | null>(null);

  useEffect(() => {
    if (!identity) return;
    let cancelled = false;
    AsyncStorage.getItem(READY_STATE_PREFIX + identity.address)
      .then(value => {
        if (!cancelled && value != null) setLastKnownReady(value === '1');
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [identity]);

  useEffect(() => {
    if (!identity || serverInfo == null || registered == null) return;
    AsyncStorage.setItem(READY_STATE_PREFIX + identity.address, serverInfo.enabled === true && registered ? '1' : '0').catch(() => {});
  }, [identity, registered, serverInfo]);

  return lastKnownReady;
};

export default useDepinChatReadyState;
