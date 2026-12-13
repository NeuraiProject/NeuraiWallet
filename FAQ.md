# Neurai Wallet FAQ

## What does a payment QR contain?

A request uses the `xna:` scheme. The amount is in XNA and can have up to eight
decimal places. The label is optional. For example, a request for one base unit
can look like `xna:<address>?amount=0.00000001&label=Coffee`.

## Where does the wallet get balances and transactions?

The app uses the Neurai backend configured for each network. Open **Settings →
Network** to see the status and endpoint for mainnet and testnet. The backend
implementations live in [blue_modules/neurai](blue_modules/neurai).

## Can I use an Electrum server?

Yes. Open **Settings → Network**, select the network, choose **Electrum**, then save a
[Neurai Electrum endpoint](README.md#wallet-servers). You can use WSS or a TLS socket.
Wallet Services and Electrum use different protocols even when both URLs start with
`wss://`. The selection changes how the wallet gets chain data and submits payments.
Your keys, recovery words and Neurai Connect sessions stay the same.

## Why are there references to satoshis and bitcoinjs-lib?

Neurai uses 100,000,000 base units per XNA. The Neurai libraries call these
units satoshis. The wallet also uses shared transaction formats and utilities
from `bitcoinjs-lib` to verify hardware signatures and process Neurai Connect
signing requests. The wallet supports Neurai accounts and payment links.
