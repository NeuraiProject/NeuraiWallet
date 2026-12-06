/**
 * The background refresh of an opened private wallet: it scans when the chain
 * tip changes, and also without a new block while the search for the wallet's
 * notes in older pool history goes on, one slice per scan.
 */
import { act, cleanup, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';

import { useC6BackgroundSync } from '../../hooks/useC6BackgroundSync';

const TIP = { height: 10, hash: 'a'.repeat(64) };
const settle = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

function setup(initial: { searching: boolean; paused: boolean; hash?: string }) {
  const rpc = jest.fn(async () => initial.hash ?? TIP.hash);
  const scan = jest.fn(async () => ({ scan: { result: { tip: TIP } } }));
  const apply = jest.fn();
  const hook = renderHook(
    (props: { searching: boolean; paused: boolean }) =>
      useC6BackgroundSync({
        active: true,
        paused: props.paused,
        tip: TIP,
        searching: props.searching,
        rpc,
        canStart: () => true,
        scan,
        apply,
      }),
    { initialProps: { searching: initial.searching, paused: initial.paused } },
  );
  return { rpc, scan, apply, hook };
}

describe('C7 background sync', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  });
  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  it('scans slice after slice while the search for notes goes on, without a new block', async () => {
    const { scan, apply, hook } = setup({ searching: true, paused: false });
    await settle(3_500);
    expect(scan.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(apply).toHaveBeenCalledTimes(scan.mock.calls.length);
    expect(hook.result.current.warning).toBe('');

    // The search is over: the next scan waits for a new block.
    hook.rerender({ searching: false, paused: false });
    const before = scan.mock.calls.length;
    await settle(20_000);
    expect(scan).toHaveBeenCalledTimes(before);
  });

  it('checks the tip every 20 s once the search is over, and scans only when it moved', async () => {
    const same = setup({ searching: false, paused: false });
    await settle(19_000);
    expect(same.rpc).not.toHaveBeenCalled();
    await settle(1_500);
    expect(same.rpc).toHaveBeenCalledTimes(1);
    expect(same.scan).not.toHaveBeenCalled();
    cleanup();

    const moved = setup({ searching: false, paused: false, hash: 'b'.repeat(64) });
    await settle(20_500);
    expect(moved.scan).toHaveBeenCalledTimes(1);
  });

  it('does not search while paused: a foreground job or another screen has the wallet', async () => {
    const { rpc, scan, hook } = setup({ searching: true, paused: true });
    await settle(5_000);
    expect(rpc).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    hook.rerender({ searching: true, paused: false });
    await settle(1_500);
    expect(scan).toHaveBeenCalledTimes(1);
  });
});
