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

1. Open the wallet side menu and choose **Add Wallet/Vault → Add MultiVault**.
   If several testnet wallets qualify, choose the HD, ECDSA or PQ wallet that
   will store the descriptor and proposals and fund any new issuances. Its card
   shows XNA and assets. Tap a root owner to reuse it or a numbered role under
   **Find vaults from my assets** to check its published group. You can also
   import a shared descriptor here.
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
5. After confirmation, open **Overview → Propose XNA payment**. The wallet checks
   roles and balances as it opens the form. Enter the destination and amount,
   then choose how to coordinate. Any two of the three payment roles can approve.
   Review the participants, threshold, amounts and fees before confirming.
   Wait for the payment to confirm before reusing the roles.

In the side menu, select **Testnet** and tap the vault card below its wallet to
resume issuance or open the vault's controls. The card shows the root or external
assets, the payment quorum and the confirmed XNA at the payment address. The
drawer checks this address with Wallet Services when balances are visible. A
dash means the balance could not be loaded. A separate administration reserve
appears in the vault details. Shared funds stay outside the personal wallet total.

The vault header shows the type, payment threshold and payment contract. In
**Overview**, compare the roles, administration rules and fingerprint with the
group. The header **QR** displays the public contract address locally, even
offline. To create a payment request, check the roles and balances, confirm
the participants and choose **Receive in the vault**. The administration
address, if separate, has its own QR for funding the reserve. **Proposals**
contains saved proposals, public votes and the DePIN group. Open **Settings**
to back up the descriptor or change vote alerts.

### Who can fund a vault and where does the change go?

Anyone can send testnet XNA to the payment contract without holding a role.
The sending wallet must support Neurai testnet contract addresses (`tnc1p…`).
NeuraiWallet supports deposits from HD, ECDSA and PQ wallets. Any change from
the deposit goes back to the sender.

When the vault spends XNA, change goes back to the contract that funded the
transaction. For example, a payment of 1 XNA from an 8 XNA input returns
7 XNA minus the fee to the payment contract. Change from a separate
administration reserve goes back to that reserve. MultiVault adds any
remainder below 0.001 XNA to the fee.

### How do the other signers find a proposal?

Everyone needs the same vault descriptor. Update all participants' apps before
sharing a new request or public vote. Existing vaults keep their addresses.
Older proposals retain their original signers and can still be completed.

**Sign together** keeps the transaction off chain until the final broadcast.

1. To volunteer when creating a request, choose **Save and confirm availability**.
   To decide later, choose **Save without replying**. Share the saved request by
   DePIN, QR or file. Any eligible holder can confirm availability and share the
   updated request. This signs a message for the current role and request. It
   cannot authorize spending. You can switch to another local wallet to collect
   its reply.
2. Open each reply in **Proposals** and save it to combine verified responses.
   Once enough holders respond, choose **Prepare transaction for signing**.
   If extra replies arrive, the app takes the required number in vault role
   order. Policies requiring every role go straight to transaction review.
3. Review the exact amount, fee, change and owner returns. You can sign and save
   in one step or save unsigned. Share it with the volunteers. Each signer checks the same
   transaction. Import their signatures and confirm the final broadcast.
   Changing the signers at this point requires a new transaction and fresh
   signatures. For large PQ signatures, use the exported file.

To use DePIN, each participant must
register their chat identity and hold the same group token at their DePIN chat
address. Use the same testnet DePIN pool and choose **Link a DePIN group** in
the vault on each device. A vault owner token alone does not grant chat access.
A PQ identity requires a PQ pool.

Save the proposal, review the group name and send it. Open the linked vault to
receive messages. Tap a message to check the transaction against your own node,
merge verified signatures and save the result. Sign and send the updated proposal
back to the group. Large signatures travel in several encrypted messages. A partial
delivery can be retried. Every eligible group recipient can read the proposal,
including members without voting rights. Anyone who receives enough signatures
can broadcast it. Hiding a message or unlinking a group does not revoke a signature.

**Public blockchain vote** uses P2AH v1 vote locks. Set the expiry in blocks.
If the wallet holds multiple eligible roles, choose which one to use.

- Choose **Review with my vote** and confirm **Publish and vote in favor** to
  submit the proposal and your vote in one transaction. Your vote counts after
  confirmation. There is no need to vote again with that role.
- Choose **Review without voting** and confirm **Publish without voting** to
  return the owner token to yourself with a NIP-048 announcement. The app then
  offers **Review my vote** or **Later**. A separate vote requires the announcement
  to confirm first and costs another network fee.

Both methods publish the complete proposal on testnet and replace your owner
outpoint. Existing signatures that spend that outpoint become invalid. Each
participant needs their own XNA for network fees. Once enough votes confirm,
open **Proposals → Review execution** to complete the payment.

Open the vault after confirmation. The wallet checks current owner outputs and
uses `getchannelmessages` for announcement history when the node has
`-channelmessageindex` enabled. The current announcement and locked votes remain
discoverable without that index. Enable vote alerts in a vault to see its count
on its card while the side menu is open. The count includes expired
votes you can recover. These checks disclose the queried roles to Wallet Services.

Check the destination, amount, fee, proposal ID, expiry and return addresses.
Voting locks your owner until execution or expiry. **You cannot retract a public
vote.** Once enough eligible roles have voted, execute the transaction before
the deadline. The payment and change are fixed from the start. The execution
fee covers returns for all eligible roles so that simultaneous votes above the
threshold can be included. The vault pays this fee and each owner used in the
transaction goes back to its holder.
If the inputs change or execution fails, keep the original descriptor. After
expiry, open that vault and choose **Return owner** for each unused vote.
Recovery requires a separate transaction and personal XNA. The owner does not
return automatically.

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
