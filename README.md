# NeuraiWallet

A mobile wallet for the [Neurai](https://neurai.org) blockchain, built with React Native.
Android is the shipping platform (Google Play); the iOS, watchOS and Mac Catalyst targets stay in
the tree but are not published yet. Software wallets generate their words on the device and keep
them in the platform secure store (encrypted again with the app password when one is set); the
JavaScript layer handles them to derive keys and sign. Hardware wallets keep the seed on the ESP32
signer (when a device is set up from the app, the words pass through the phone's memory on the way
to it). No seed or private key is sent to a server.

NeuraiWallet is a fork of [BlueWallet](https://github.com/BlueWallet/BlueWallet). The
navigation shell, the theming, the encrypted storage and the settings screens come from there;
the wallet, transaction, asset and messaging layers are Neurai's own and are built on the
`@neuraiproject/*` libraries (`neurai-key`, `neurai-jswallet`, `neurai-create-transaction`,
`neurai-sign-transaction`, `neurai-depin-msg`, `neurai-message`, `neurai-silent-payments`).

## Screenshots

This version redesigns the interface. The home shows the wallet's balance, its shortcuts and the
latest transactions, with a bottom bar for Home, Assets, the QR scanner, Privacy and Settings.
Send, Receive, the transaction screen, the settings and the unlock screen were redesigned, and the
app's messages and confirmations are now bottom sheets in the same style instead of system
dialogs. The light and dark themes follow the phone or are set in Settings → General.

<table>
  <tr>
    <td align="center"><img src=".github/screenshots/unlock.png" width="200" alt="Unlock screen with the app password field"><br><sub>Unlock</sub></td>
    <td align="center"><img src=".github/screenshots/home.png" width="200" alt="Home with balance, shortcuts, DePIN and Assets cards and the bottom bar"><br><sub>Home</sub></td>
    <td align="center"><img src=".github/screenshots/send.png" width="200" alt="Send screen with recipient, XNA or asset, amount and coin control"><br><sub>Send</sub></td>
    <td align="center"><img src=".github/screenshots/receive.png" width="200" alt="Receive screen with the address QR code"><br><sub>Receive</sub></td>
  </tr>
  <tr>
    <td align="center"><img src=".github/screenshots/transaction-dark.png" width="200" alt="Transaction screen in the dark theme with fee, block and recipients"><br><sub>Transaction (dark theme)</sub></td>
    <td align="center"><img src=".github/screenshots/settings.png" width="200" alt="Settings with server status, quick settings and all sections"><br><sub>Settings</sub></td>
    <td align="center"><img src=".github/screenshots/backup-reminder.png" width="200" alt="Bottom sheet asking whether the wallet was backed up"><br><sub>Messages as bottom sheets</sub></td>
  </tr>
</table>

<sub>Testnet wallet on the Android emulator.</sub>

## What it does

* **HD wallets** on Neurai's BIP44 path, created from a 12-word mnemonic or imported from one.
* **ECDSA wallets** with bech32m witness v3 addresses (`m/84'`), on testnet for now.
* **Post-quantum wallets** signed with ML-DSA-44, using bech32m `AuthScript` addresses.
* **Hardware wallet** support over USB serial for the Neurai ESP32 signer: the device holds the
  seed and signs; the phone builds and broadcasts. Setting a device up from the app generates or
  takes the words on the phone and sends them over USB once.
* **Neurai Assets** — the native tokens of the chain (root, sub, unique/NFT, owner, restricted,
  qualifier and DePIN assets) are listed per wallet and can be sent from the Send screen.
* **[MultiVault](FAQ.md#how-do-i-try-multivault-on-testnet)** uses P2AH to let 2–16 owner tokens
  control a shared testnet address. Use independent owners or create a group with separate
  approval rules for payments and root administration. HD, ECDSA and PQ software wallets
  can sign together.
* **Silent payments (NIP-047)** — ECDSA wallets show a reusable payment code (`nsp1…`, `tnsp1…` on
  testnet) and find the payments made to it. Software wallets can pay a code (XNA only); Legacy
  and PQ coins go in two transactions through the wallet's own ECDSA bridge address, both saved
  before the first is sent, and the home offers to finish a payment left halfway.
* **DePIN messaging** — a token-gated chat, opened from its card on the home (see below).
* **Neurai Connect** — QR login and dApp sessions (see below).
* **Seldon v1 (testnet)** — private XNA notes with zero-knowledge proofs built on the
  phone (see below).
* **App password** — with a password set, the wallet store is encrypted with Argon2id (64 MiB,
  3 passes) and XChaCha20-Poly1305 from libsodium, built into the Android app. Stores written by
  older versions keep opening and can be moved to the new format after unlocking or from
  Settings → Security. See [`SECURITY.md`](SECURITY.md).
* **Android widgets** — Neurai Price and Neurai Market: the XNA price in the app's currency, its
  24-hour change, market cap and volume, from CoinGecko.
* Inherited from BlueWallet and still in use: biometric unlock on the sensitive screens, raw
  transaction broadcast, fiat rates and 50+ UI languages. (The decoy-storage "plausible
  deniability" feature was removed; a store that still holds a decoy keeps opening with each
  password.)

## Networks

Six chain identifiers are wired in parallel, one per network for each wallet kind: Legacy
P2PKH, ECDSA witness v3 and post-quantum. Switching the active network changes the backend URL,
the address prefixes, the BIP44 coin type and the bech32m HRP in one step. They are defined in
`blue_modules/neurai/networkConfig.ts`:

| Chain | Network | Keys | Addresses | BIP44 coin type |
| --- | --- | --- | --- | --- |
| `xna` | mainnet | legacy ECDSA (secp256k1) | base58, P2PKH version 53 (`N…`) | 1900 |
| `xna-test` | testnet | legacy ECDSA (secp256k1) | base58, P2PKH version 127 | 1 |
| `xna-ecdsa` | mainnet | ECDSA (secp256k1), `m/84'` | bech32m strict ECDSA v3, HRP `nq` (`nq1r…`) | 1900 |
| `xna-ecdsa-test` | testnet | ECDSA (secp256k1), `m/84'` | bech32m strict ECDSA v3, HRP `tnq` (`tnq1r…`) | 1 |
| `xna-pq` | mainnet | post-quantum ML-DSA-44 | bech32m AuthScript v1, HRP `nc` (`nc1p…`) | 1900 |
| `xna-pq-test` | testnet | post-quantum ML-DSA-44 | bech32m strict PQ v2, HRP `tpq` (`tpq1z…`) | 1 |

These are the app's own names. `neurai-key` 5 reuses `xna` / `xna-pq` for other address types,
so every direct call goes through `blue_modules/neurai/keyNetwork.ts`; the Legacy and mainnet PQ
derivations are unchanged (mainnet PQ addresses keep their commitment, re-encoded from the old
`nq1p…`). Testnet was reset with a new genesis: testnet PQ wallets moved to the node's strict PQ
type, and cached testnet state (balances, history, DePIN pins and sessions) from the old chain is
discarded on load (`AbstractNeuraiWallet.fromJson`, `blue_modules/neurai/testnetReset.ts`).

ECDSA and PQ wallets can only be created on testnet for now: the node accepts witness v3 and v2
outputs only where those families are active, so the mainnet options stay disabled until then.
ECDSA wallets use ordinary compressed secp256k1 keys. DePIN chat supports Legacy and strict ECDSA identities in both pool modes, and strict PQ identities (testnet) in the post-quantum mode.

### Wallet servers

The default is `neurai-wallet-services` over WSS. To use
[Electrum for Neurai](https://github.com/NeuraiProject/electrum-neurai), open
**Settings → Network**, select mainnet or testnet, then select **Electrum**.
Choose a preset or enter the URL of an Electrum server. The wallet verifies the protocol,
genesis hash and response to a tip and ping request before saving an Electrum endpoint.
It checks the chain again on every connection before sending script hashes or transactions.

| Neurai server | Electrum over WebSocket | Electrum over TLS |
| --- | --- | --- |
| Mainnet 1 | `wss://electrumx1.neurai.top:50004` | `ssl://electrumx1.neurai.top:50002` |
| Mainnet 2 | `wss://electrumx2.neurai.top:40004` | `ssl://electrumx2.neurai.top:40002` |
| Mainnet 3 | `wss://electrumx3.neurai.top:30004` | `ssl://electrumx3.neurai.top:30002` |
| Testnet | Enter your own endpoint | `ssl://electrumx-testnet1.neurai.top:60002` |

The [mainnet list](https://github.com/NeuraiProject/electrum-neurai/blob/HEAD/electrum/servers.json)
and [testnet list](https://github.com/NeuraiProject/electrum-neurai/blob/HEAD/electrum/servers_testnet.json)
publish the TLS endpoints. The mainnet servers advertise the WSS ports via `server.features`.
Availability can change. If a check fails, the saved settings stay in effect.

`ElectrumBackend` supports XNA and token balances, history, unspent outputs, subscriptions
and transaction broadcast. It verifies transaction identifiers and checks the value and script
of each input against the funding transaction. The wallet relies on the server for chain status
and the completeness of its history. A server can associate the script hashes it receives.

The wallet only contacts the selected service for wallet queries. Seldon operations,
silent payment scanning and operations that need full-node policy checks require Wallet Services.
To use DePIN with Electrum, select a separate Wallet Services endpoint in DePIN settings.
The Neurai Connect relay is configured independently.

## DePIN messaging

Neurai's DePIN assets (`&NAME`) carry a chat: holders of the same token can message each other
end to end encrypted, relayed by a DePIN-enabled Neurai node rather than by a server of ours.
The app derives a dedicated account-100 chat identity: `m/44'/coin'/100'/0/0` for Legacy wallets, `m/84'/coin'/100'/0/0` for ECDSA wallets and `m_pq/100'/coin'/100'/0'/0'` (strict PQ, `tpq1z…`) for testnet PQ wallets. The selected exact address is passed to neurai-depin-msg 6.x; a key is not silently changed to its Legacy alias. Mainnet PQ wallets have no chat until the network upgrade accepts strict PQ addresses and reception key registrations there.

A pool runs one of two modes, and the wallet follows the one it pins:

* **Classic** (RPC 6, ECIES format 3): Legacy and strict ECDSA members, whose revealed public keys the messages are encrypted to.
* **Post-quantum** (RPC 7, ML-KEM-768 envelope format 4): members of the three families, each with a reception key registered on chain (`NKEM`). The key is the receive/v1 key derived from the wallet words (BIP39 seed, then HKDF-SHA512 bound to the network and the address), so the same words give the same key in any client; its secret half stays in memory. Authenticated requests travel sealed to the pool's transport key.

Requests go over the WSS service (the wallet's, or one set for DePIN alone; a plain `ws://` server is accepted only at a 192.168.0.x or 192.168.1.x address on the local network, the same hosts Android lets through without TLS). Bootstrap pins the expected genesis, root and pool identity: the pool key in the classic mode, the pool address in the post-quantum mode. A server that presents another identity, or switches mode, is held: nothing is read or sent, and the DePIN section shows both fingerprints until the user trusts the new identity (exactly the one shown) or changes the server. Every addressed call signs all arguments and the verified instance/membership context; replies are authenticated against the locally computed request hash before decryption. The WSS backend includes `depin.receive_seq` and serializes cursor integers exactly.

Reads use admission sequences instead of sender timestamps/hashes. The full cursor is kept with its decrypted history in memory, scoped to the endpoint/address/token. Nonces cannot cross an instance/revision, address or scope. Membership changes refresh recipients and renew challenges; a read has one bounded recovery attempt. A changed stream restarts pagination with hash deduplication. Late messages with old sender timestamps are not skipped, and bounded page loops continue on the next poll.

The recipient picker reads a verified directory. Private messages select the exact recipient plus the sender, including ECDSA destinations, even if the complete group is larger than a single message allows. Group limits and complete-directory requirements are enforced locally. Group sends rebuild once only after an authenticated membership/recipient rejection; an ambiguous submission result is never retried automatically. The existing independent recipient audit remains advisory; a pool signature is not independent proof of asset ownership.

To receive, the chat identity publishes the key others encrypt to, with one tap. In a classic pool, a reveal spends a small burn from the chat address. In a post-quantum pool, the `NKEM` registration follows the consensus template: one input from the chat address's largest coin (SIGHASH_ALL), output 0 back to the same address minus the fee, output 1 the zero-value `NKEM` script; it costs only the fee. An address keeps its first registration for life, so a key registered from other words is reported, not replaced. Settings select the wallet service endpoint. Hardware (ESP32) messaging needs firmware with DePIN RPC 6 / format 3, and only in classic pools; older firmware is reported as unsupported instead of falling back to obsolete reads.

The published `@neuraiproject/neurai-rpc@0.12.1` and `@neuraiproject/neurai-depin-msg@6.0.2` are installed from npm. Exact versions and registry integrity are pinned in `package-lock.json`.

## Neurai Connect

Neurai Connect is the wallet ↔ web link: a site shows a QR code, the user scans it with
NeuraiWallet, approves on the phone, and the site is either logged in ("Sign in with Neurai",
a CAIP-122 message signed with the chosen address) or holds a dApp session it can later use to
ask the wallet for `getAccountAddresses` and `signMessage`. Legacy and ECDSA software wallets also
answer `signPsbt` and `neurai_getAccountXpub` when the site lists them as optional methods
(`sendTransfer` is declared by the `bip122` profile but not implemented yet). Traffic goes through a relay
that only ever sees opaque encrypted blobs and random topics; no private key leaves the device.

- **Which address answers**: the first address of the wallet, so the account on a site stays the same
  however many payments arrive. On the login and connection screens the user can pick another receive
  address of a Legacy or ECDSA wallet (or of a PQ wallet that does not reuse its address); a hardware
  wallet always answers with the key its device signs with. A session keeps the address it was approved
  with. A login can instead use a private identity, derived from the site's domain (Legacy wallets only).
- **`signPsbt`**: the wallet decodes the PSBT before anything is signed. It shows every output
  with its address and asset, what comes back to the wallet, what leaves it and the fee
  (`blue_modules/neurai/connect/psbt.ts`). It signs only the requested inputs of its own addresses,
  only with SIGHASH_ALL, and returns `partialSig` entries for the site to finalize. It never broadcasts.
  Post-quantum inputs are refused, because a PSBT has no field for an ML-DSA-44 signature.
- **`neurai_getAccountXpub`** (Neurai extension): after the user approves, the wallet returns
  `{ xpub, path, addressType }` for account 0: `m/44'/coin'/0'` for Legacy and `m/84'/coin'/0'` for ECDSA
  (`blue_modules/neurai/connect/xpub.ts`). With it, a site sees every receive (`0/i`) and change (`1/i`)
  address but cannot spend. The wallet shares the account key, never the master key.
The wallet side lives in `blue_modules/neurai/connect/` (relay client, session storage, signer,
per-domain identities) with the approval screens in `screen/connect/`, and pairings arrive as
`nc:` URIs from the scanner or as `neuraiwallet://connect?uri=…` deep links, recognised by
`class/neurai-uri-match.ts`.

## Seldon v1 on testnet

Open **Privacy** in a testnet software wallet and select account 0–63. Account 0
supplies the last confirmed private balance shown on Home. The same recovery words,
BIP39 passphrase and account number recover the same private address across wallet
types. Use disposable funds and avoid concurrent spenders for the same seed.

The wallet uses the independent Seldon activation at height 10, the testnet genesis
and the verifier profile in `@neuraiproject/neurai-privacy` 0.6.1. Select a Wallet
Services endpoint with the new public Seldon reads, backed by an unpruned validating
node with `txindex=1`. A full replay from activation can take time. If the branch
changes during a scan, refresh before spending. A failed scan invalidates the
balance. Locking or leaving the tab closes the local session.

With `getseldonupdates` on both the node and Wallet Services, the worker
requests up to 4096 heights at once and checks confirmed actions locally.
It skips an entirely empty history when both cumulative counters are zero.
Older services use full blocks and follow `nextblockhash` when available.
The app can reuse a public prefix of up to 1 MB after checking its last
hash against the active chain. No wallet identifier, note or key is cached
by this scanner.

This test build pins the local 0.6.1 tarball under `vendor/`. Once that
exact version is published, run `npm install --save-exact @neuraiproject/neurai-privacy@0.6.1`
and `npm run privacy:host`, then remove the unreferenced archive.

- **Deposit** from a testnet ECDSA v3 or strict PQ v2 wallet. If there is no
  confirmed output worth exactly the deposit plus the pool fee, review the
  transparent self-payment first. After confirmation, refresh the same account
  and review the prefilled deposit. The app checks the previous transaction,
  output script, amount and unsigned template before signing the funding input.
- **Send** to a complete SLA1 address (2,596 characters starting with
  `xsel534c4131`). The worker selects a note, split or two-note join.
- **Withdraw** a single note minus the fee to testnet P2SH, AuthScript v1,
  PQ v2 or ECDSA v3. Direct Legacy P2PKH deposits and payouts are excluded.
- Review the amount, fee and destination before broadcasting. An encrypted
  pending transaction survives restarts. Refresh to check confirmation before
  retrying the original transaction. Discarding a local copy cannot undo a payment.

### Payment and account reviews

**Review** offers experimental tools for the MiCA pilot. They do not establish
legal compliance or the identity of the payer. A local payment proof discloses
one confirmed payment's first private output. Verify the JSON on device with the
independently agreed address and amount. Incoming keys reveal receipts including
change. Audit keys additionally link spends and can reveal outgoing payments.
A copied key covers past and future activity and cannot be revoked.

Account review requires a separate trusted HTTPS endpoint on localhost or a private
IPv4 address, with Basic authentication, valid TLS, no redirection and request logging
disabled. Configure a private TLS frontend for the test node if needed. Enter a
test read key and independently obtained account address. Confirm the endpoint
before sending the key. The app requests a temporary session, checks the interval
and end block, rejects partial or unbalanced audit reports and requests session
removal even on failure. Reports are unsigned and cover one account. Keep copies private.

### Local engine and tests

`npm run privacy:host` (also run during postinstall) embeds the SDK worker and its
matching Rust WASM in a network-isolated WebView. The generated module is
`blue_modules/neurai/privacy/hostHtml.generated.ts`. Hermes handles the wallet,
signing, RPC and broadcast. The SDK verifies the packaged WASM before use.

Run `privacy-host/e2e/run.sh` after building the host. It exercises the worker in
Chromium with a synthetic branch, including a split, payment disclosure, withdrawal
and final balances. The default runner uses Docker. For a local Chromium browser
set `BROWSER_PATH` and pass a directory containing `node_modules/playwright-core`.

## Build and run

Node 22.11.0 or newer is required (see the `engines` field in `package.json`). Check yours with
`node --version && npm --version`.

```bash
git clone https://github.com/neuraiproject/NeuraiWallet.git
cd NeuraiWallet
npm ci
```

`npm ci` installs the exact versions pinned in `package-lock.json`, applies the native patches in
`patches/` and builds the privacy host page. It stops if a patch does not apply.

The Android app includes a subset of libsodium 1.0.22 for the store encryption, vendored
unmodified in `android/walletcrypto` and checked against the signed release
(`npm run lint:libsodium` fails on any edit). Update it only with
`scripts/update-libsodium.sh <version>`: it verifies the release signature and the pinned test
vectors before replacing anything.

Start the Metro bundler in one terminal:

```bash
npm start
```

Then, in another terminal:

```bash
npm run android        # build and install on a connected device or emulator
npm run ios            # build and run on the iOS simulator
```

For iOS you need the CocoaPods dependencies first (`npx pod-install`), and for macOS via Mac
Catalyst open `ios/BlueWallet.xcworkspace` in Xcode and run the `BlueWallet` scheme (the Xcode
project still carries the upstream name). The Apple targets are not released yet: they have no
native encryption module and keep the older store format.

Useful extras while developing:

```bash
npm run adb              # adb reverse tcp:8081, so a device can reach Metro
npm run android:relaunch # force-stop and relaunch the installed app
npm run clean            # gradle clean + wipe caches and node_modules, then npm i
npm run clean:ios        # wipe node_modules and Pods, reinstall, reset the Metro cache
npm run android:clean    # gradle clean, then rebuild and run on Android
```

## Tests

```bash
npm test             # everything: lint + unit + integration
npm run lint         # tsc (app and privacy host), unused loc keys, vendored libsodium, then eslint
npm run lint:eslint  # eslint alone; npm run lint:fix applies its fixes
npm run unit         # jest, every tests/unit/*.test.* file
npm run integration  # jest tests/integration (a local server, runs offline)
```

The unit suite runs independently and mocks the native
modules in `tests/setup.js`. Storage tests use `tests/unit/helpers/storage-double.ts`, which
simulates the secure store and the Realm backup with their failure modes. Unit and integration
tests run offline without secrets.

The Detox smoke tests under `tests/e2e/` use a fresh emulator profile. They open the import form, check both
Neurai networks and search the currency list. The network screen may contact the configured
servers. The tests do not require a successful connection.

```bash
npm run e2e:debug         # build a debug APK if needed, then run the e2e suite
npm run e2e:release-test  # run the suite against a release build
```

## Where the code lives

| Directory | What is in it |
| --- | --- |
| `components/` | React components (the home in `components/home/`, the privacy pool in `components/privacy/`, the app's messages in `AppDialog.tsx`) and the context providers (`SettingsProvider`, `StorageProvider`) |
| `class/` | Core business logic, including the wallet implementations in `class/wallets/` |
| `blue_modules/` | Utility modules: currency, encryption, filesystem, and the Neurai network layer in `blue_modules/neurai/` and the ESP32 driver in `blue_modules/neurai-hw/` |
| `screen/` | Screens grouped by feature: `wallets`, `send`, `receive`, `transactions`, `settings`, `connect` |
| `navigation/` | React Navigation setup and the typed param lists |
| `hooks/` | Custom hooks (`useStorage`, `useSettings`, `useBiometrics`, the DePIN chat hooks, …) |
| `loc/` | Localisation; `loc/en.json` is the source, alongside 50+ translations |
| `models/` | Type definitions for units, fiat currencies and block explorers |
| `tests/` | `tests/unit/`, `tests/integration/` and `tests/e2e/` |
| `android/`, `ios/` | The native projects; `android/walletcrypto/` holds the vendored libsodium and its JNI bridge |
| `codegen/` | Specs of the app's own native modules (`WalletCrypto`) |
| `privacy-host/` | The WebView page that runs the privacy pool's proving code |
| `scripts/` | Build, lint and maintenance scripts (libsodium update, Seldon worker bundling) |

Conventions for contributors are in [`CONTRIBUTING.md`](CONTRIBUTING.md). Common questions are
answered in [`FAQ.md`](FAQ.md).

## Licence

MIT. See [`LICENSE`](LICENSE). NeuraiWallet derives from BlueWallet, which is also MIT licensed.
