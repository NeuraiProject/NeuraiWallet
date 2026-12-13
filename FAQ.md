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

## How do I try MultiVault on testnet?

Select **Neurai Wallet Services** for testnet under **Settings → Network**. MultiVault
uses the service's asset index and transaction checks. You can mix HD, ECDSA and PQ
software wallets in one group. For PQ roles, use testnet addresses starting with
`tpq1z` and update every participant's app before signing. The P2AH address stays
the same when an owner moves to a PQ address. You can try the whole flow with
several testnet wallets on one phone.

1. Tap **MultiVault** on an HD, ECDSA or PQ testnet wallet. That wallet holds your
   descriptors and proposals and funds new issuances. **Add wallet → Testnet →
   MultiVault** asks which wallet to use when several qualify. The wallet card
   shows XNA and assets. Tap a root owner to reuse it or a numbered role under
   **Find vaults from my assets** to check its published group.
2. Choose **Create MultiVault → Common root → DePIN root**. Use an unused name and
   three different testnet addresses. Try two approvals for payments and three for
   administration. The creator needs 40 testnet XNA for the four burns, plus fees.
3. Review each issuance and wait for confirmation before continuing. Reopen the
   saved draft to resume. Each burn is irreversible. The last issuance transfers
   the root owner to the administration address and publishes the rules.
4. Participants can use **Find vaults from my assets** once the group is confirmed.
   Keep a copy of the descriptor with each participant. Compare the fingerprint,
   roles and addresses with one another before sending a small deposit to the
   payment address. A separate administration address needs its own XNA for fees
   and burns.
5. After confirmation, propose a payment, select the two roles that will sign,
   review it and save it. Sign with the current wallet, choose another local signer
   explicitly, or share the proposal by QR, text or file. Each signer opens the same
   vault, imports the proposal, checks the destination, amount, fee and owner
   returns, then shares the signed proposal. Import the signatures and approve
   the final broadcast. Wait for confirmation before reusing those roles.
   PQ signatures increase the fee and the number of QR frames. For large
   proposals, share the exported text file.

**Independent owners** such as `ALICE!`, `BOB!` and `CARL!` skip issuance and shared
administration. Share the descriptor directly. Recovery words alone cannot reconstruct
these rules. Ordinary asset units and unique NFTs cannot act as signing roles.

Each owner token carries a vote. Transferring one transfers the vote, and one person
can control several. Issuing another role does not change the current participants.
When changing a common root's rules, issue any new numbered roles first. A migration
updates the root and its announcement. Keep the old descriptor and use its original
threshold to move any remaining balances to the new addresses.

## Why are there references to satoshis and bitcoinjs-lib?

Neurai uses 100,000,000 base units per XNA. The Neurai libraries call these
units satoshis. The wallet also uses shared transaction formats and utilities
from `bitcoinjs-lib` to verify hardware signatures and process Neurai Connect
signing requests. The wallet supports Neurai accounts and payment links.
