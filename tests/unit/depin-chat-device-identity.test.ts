/**
 * The DePIN identity a NeuraiHW reveals belongs to the wallet it was revealed
 * for. A PQ wallet opened after a Legacy one asks the device for its own strict
 * PQ identity (m_pq/100'/1'/100'/0'/0') instead of reusing the cached Legacy one
 * (m/44'/1'/100'/0/0); the same wallet coming back reuses its own without
 * another on-device approval.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { CHAIN_PARAMS } from '../../blue_modules/neurai/networkConfig';
import { useDepinChatDeviceIdentity } from '../../hooks/useDepinChatDeviceIdentity';
import type { DepinChatNetwork } from '../../blue_modules/neurai/depinChatIdentity';

const mockRequests: Array<{ addressType?: string }> = [];
/** A device still in a Legacy session answers every identity request for it (neurai-sign-esp32 0.12.0). */
const mockLegacySession = { value: false };
const mockDevice = {
  ping: async () => ({ status: 'success', capabilities: ['depin_identity'] }),
  getDepinSupport: async () => ({ status: 'success' }),
  getDepinIdentity: async (options: { addressType?: string }) => {
    mockRequests.push(options);
    if (options.addressType === 'strict_pq' && !mockLegacySession.value) {
      return {
        address_type: 'strict_pq',
        address: 'tpq1z' + 'q'.repeat(58),
        pubkey: 'ab'.repeat(1312),
        path: "m_pq/100'/1'/100'/0'/0'",
        network: 'xna-test',
        genesis: mockGenesis.value,
      };
    }
    return {
      address_type: 'legacy',
      address: 'tLegacyDepinIdentity000000000000000',
      pubkey: '02' + '11'.repeat(32),
      path: "m/44'/1'/100'/0/0",
      network: 'xna-test',
      genesis: mockGenesis.value,
    };
  },
};
const mockGenesis = { value: undefined as string | undefined };

jest.mock('../../blue_modules/neurai-hw/useNeuraiHwDevice', () => ({
  useNeuraiHwDevice: () => ({ connect: async () => mockDevice, disconnect: async () => undefined, error: null }),
}));
jest.mock('../../blue_modules/neurai-hw/deviceQueue', () => ({ withDevice: (op: () => Promise<unknown>) => op() }));

type Result = ReturnType<typeof useDepinChatDeviceIdentity>;

async function mount(walletID: string, network: DepinChatNetwork) {
  const handle = {} as { current: Result; renderer: TestRenderer.ReactTestRenderer };
  function Probe(props: { walletID: string; network: DepinChatNetwork }) {
    handle.current = useDepinChatDeviceIdentity({ enabled: true, network: props.network, walletID: props.walletID });
    return null;
  }
  await act(async () => {
    handle.renderer = TestRenderer.create(React.createElement(Probe, { walletID, network }));
  });
  const show = async (id: string, net: DepinChatNetwork) => {
    await act(async () => handle.renderer.update(React.createElement(Probe, { walletID: id, network: net })));
  };
  return { handle, show };
}

beforeEach(() => {
  mockRequests.length = 0;
  mockLegacySession.value = false;
  mockGenesis.value = CHAIN_PARAMS['xna-test'].expectedGenesisHash ?? undefined;
});

test('a PQ wallet opened after a Legacy one reveals its own strict PQ identity', async () => {
  const { handle, show } = await mount('legacy-wallet', 'xna-test');
  await act(async () => handle.current.reveal());
  expect(handle.current.identity).toMatchObject({ family: 'legacy', path: "m/44'/1'/100'/0/0" });

  // The PQ wallet does not inherit the Legacy identity: it waits for its own reveal.
  await show('pq-wallet', 'xna-pq-test');
  expect(handle.current.identity).toBeNull();
  expect(handle.current.phase).toBe('idle');

  await act(async () => handle.current.reveal());
  expect(mockRequests.map(r => r.addressType)).toEqual(['legacy', 'strict_pq']);
  expect(handle.current.identity).toMatchObject({ family: 'pq', path: "m_pq/100'/1'/100'/0'/0'", coinType: 1, account: 100 });
  await act(async () => handle.renderer.unmount());

  // Coming back to the PQ wallet reuses its identity without asking the device again.
  const again = await mount('pq-wallet', 'xna-pq-test');
  expect(again.handle.current.identity).toMatchObject({ family: 'pq' });
  expect(again.handle.current.phase).toBe('ready');
  expect(mockRequests).toHaveLength(2);

  // Another wallet on the same network does not get it either.
  await again.show('other-pq-wallet', 'xna-pq-test');
  expect(again.handle.current.identity).toBeNull();
  await act(async () => again.handle.renderer.unmount());
});

test('a PQ wallet refuses the Legacy identity of a session still open on the device', async () => {
  mockLegacySession.value = true;
  const { handle } = await mount('pq-wallet-2', 'xna-pq-test');
  await act(async () => handle.current.reveal());
  expect(mockRequests.map(r => r.addressType)).toEqual(['strict_pq']);
  expect(handle.current.identity).toBeNull();
  expect(handle.current.phase).toBe('error');
  expect(handle.current.error).toBe('The device answered with its legacy DePIN identity instead of strict_pq');
  await act(async () => handle.renderer.unmount());
});
