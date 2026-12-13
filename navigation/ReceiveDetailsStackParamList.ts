import type { XnaUnit } from '../models/xnaUnits';

export type ReceiveRequest = {
  label: string;
  amount: string;
  unit: XnaUnit;
  /** Snapshot the conversion so the displayed amount always matches the QR. */
  xna?: string;
};

export type ReceiveDetailsStackParamList = {
  ReceiveDetails: {
    walletID?: string;
    address?: string;
    request?: ReceiveRequest;
  };
  ReceiveCustomAmount: {
    request?: ReceiveRequest;
  };
};
