import { Platform } from 'react-native';
import loc from '../loc';

const clipboard = { iconValue: Platform.OS === 'ios' ? 'document.on.clipboard' : 'ic_menu_file' };

export const CommonToolTipActions = {
  CopyTXID: {
    id: 'copyTX_ID',
    text: loc.transactions.details_copy_txid,
    icon: clipboard,
  },
  CopyBlockExplorerLink: {
    id: 'copy_blockExplorer',
    text: loc.transactions.details_copy_block_explorer_link,
    icon: clipboard,
  },
  OpenInBlockExplorer: {
    id: 'open_in_blockExplorer',
    text: loc.transactions.details_view_in_browser,
    icon: { iconValue: 'link' },
  },
  CopyAmount: {
    id: 'copyAmount',
    text: loc.transactions.details_copy,
    icon: clipboard,
  },
  CopyNote: {
    id: 'copyNote',
    text: loc.transactions.details_copy_note,
    icon: clipboard,
  },
  ImportWallet: {
    id: 'importWallet',
    text: loc.wallets.add_import_wallet,
    icon: { iconValue: 'square.and.arrow.down.on.square' },
  },
  Hide: {
    id: 'hide',
    text: loc.total_balance_view.hide,
    icon: { iconValue: 'eye.slash' },
  },
  ViewInFiat: {
    id: 'viewInFiat',
    text: loc.total_balance_view.display_in_fiat,
    icon: { iconValue: 'coloncurrencysign.circle' },
    hidden: false,
  },
  ViewInXna: {
    id: 'viewInXna',
    text: loc.total_balance_view.display_in_xna,
    icon: { iconValue: 'circle.grid.3x3' },
    hidden: false,
  },
  Details: {
    id: 'details',
    text: loc.send.create_details,
    icon: { iconValue: Platform.OS === 'ios' ? 'info.circle' : 'ic_menu_info_details' },
  },
} as const;
