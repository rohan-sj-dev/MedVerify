# Demo runbook: the MedVerify supply chain on Hyperledger Fabric

About 15 minutes. Two phones: one signed in as staff (it plays every company
in turn), one as a consumer. A laptop runs the server and the Fabric network.

What the audience should leave with: **a pack's code is only as good as the
record behind it.** Here each company writes its own steps to a shared ledger
that no single company controls, so a consumer's scan can tell a real pack
from a copied or recalled one, and say why.

---

## Before you present (20 minutes ahead)

1. **Fabric.** Open Ubuntu, go to the project, start the network and leave the
   window open (closing it stops Fabric):
   ```
   cd /mnt/c/Users/drsam/Downloads/ML/CounterFeitD
   bash src/hyperledger/network/start.sh
   ```
   First time on a machine: `bash src/hyperledger/network/up.sh` instead (see
   [hyperledger.md](hyperledger.md)), then `npm run demo:setup` on Windows.
2. **Server.** In a PowerShell window in the project, with `LEDGER=fabric` in `.env`:
   ```
   npm start
   ```
   It should print `registry: fabric`. Leave the window open; stop it only with Ctrl+C.
3. **Address.** `ipconfig` → the Wi-Fi IPv4 address. If it is not the one the
   APK was built for, rebuild:
   `flutter build apk --debug --dart-define=MEDVERIFY_API=http://<address>:3000` (in `app/`).
   Both phones on the same Wi-Fi as the laptop; check each opens
   `http://<address>:3000/health` in its browser.
4. **Rehearse.** `npm run demo:check`. Every line must say ✓ and it ends with
   "ready to present". It uses its own batches, so it never touches yours.
5. **Phones.** Staff phone: open the app, **Staff sign in** as `maker`
   (password `medverify-demo`). Consumer phone: open the app on its home screen.
   Turn the staff phone's brightness up: the consumer phone scans codes off it.

Logins: `maker` (manufacturer), `depot` (distributor), `chemist` (pharmacy),
`inspector` (regulator). All with `medverify-demo`.

---

## The demo

Say what each company is doing *in the real world* before tapping. Point out
the ledger transaction at the end of every action: that is the proof.

| # | Phone | Do | Expect | Say |
|---|---|---|---|---|
| 1 | Staff (`maker`) | **Register a drug**: GTIN `08901234567906`, Crocin 650, Paracetamol, 650 mg, Tablet. Then **Create a batch** `B1`, same GTIN, made a month ago, expires in two years | "Done", with a ledger transaction each | "Only a registered manufacturer can do this, and only for its own drugs. The chaincode checks it, not just the app." |
| 2 | Staff | **Make packs**: batch `B1`, 4 packs | 4 DataMatrix codes on screen | "Each pack gets a random serial. The ledger stores only its hash, so nobody can list valid codes from it." |
| 3 | Consumer | **Scan a pack**: scan pack 4 off the staff phone | **SUSPECT**: scanned before it left the factory | "A code seen in public before the pack shipped has leaked. Exactly what counterfeiters do." |
| 4 | Staff | Back on the labels (or make fresh ones), **Ship packs** → Pune Medical Distributors, scan packs 1–3 → Done | "3 packs shipped" | "Shipping doesn't hand them over yet…" |
| 5 | Staff | Sign out, sign in as `depot`. **Receive packs**, scan 1–3. Then **Ship packs** → Kothrud Pharmacy, 1–3 | Two transactions | "…ownership moves only when the receiver accepts. Two signatures, two companies." |
| 6 | Staff | Sign in as `chemist`. **Receive packs**, 1–3 | Transaction | |
| 7 | Consumer | Scan pack 1 | **GENUINE**, and the **Supply chain** card: made → shipped → received → shipped → delivered, each with its transaction | "This journey was written by four separate companies, and read straight off the ledger." |
| 8 | Staff (`chemist`) | **Sell a pack**: pack 1 | Transaction | |
| 9 | Consumer | Scan pack 1 again | GENUINE, journey ends "Sold by pharm-pune-07" | |
| 10 | Staff (`chemist`) | **Create a batch** isn't in the menu. Try **Receive packs** with pack 4 (never shipped to you) | "Not recorded: code 1 was not shipped to you" | "The rules live on the ledger: a pharmacy cannot accept stock nobody sent it." |
| 11 | Consumer (and any phones in the room) | Scan pack 1 (sold) from 6 different phones | From the 6th: **SUSPECT** (copied code) | "A sold pack is scanned by its owner. Six phones on one sold pack means its code has been copied. The person scanning is warned; the ledger is not changed, since shoppers also scan packs in the pharmacy before buying." |
| 12 | Staff (`inspector`) | **Recall a batch**: `B1`, "Failed dissolution test" | Transaction | "One write reaches every pack of the batch, wherever it is." |
| 13 | Consumer | Scan pack 2 | **SUSPECT: batch recalled**, journey ends "Batch recalled" | |
| 14 | Consumer | Scan a medicine bought today (QR or barcode) | Its best available answer: the web agent's check of the maker's site and CDSCO lists, or "Cannot be verified" | "This is every pack today. Compare it with step 7: that's what a shared ledger adds." |

| 15 | Staff (any login) | **Ledger activity** | Every step above, newest first: who did it, its transaction and block, and "endorsed by" two organisations | "Each of these was agreed by peers of two different organisations before it was written. That's the blockchain doing its job." |

Short on time: do 1–2, 4–7, 11, 12–13, 15.

---

## If something goes wrong

| Symptom | Cause | Fix |
|---|---|---|
| App: "Could not reach the server" | Wrong address, other Wi-Fi, or server stopped | Phone browser → `http://<address>:3000/health`. Restart the server; rebuild the APK if the address changed |
| App: "The ledger is not reachable right now" | Fabric stopped (its Ubuntu window was closed) | Ubuntu: `bash src/hyperledger/network/start.sh`, wait 20 s, try again |
| "Bad GTIN" | A typo in the number | The app names the digit it should end in. Use `08901234567906` |
| "Drug … already exists" | Registered in an earlier run | Fine: go on to **Create a batch** with it |
| "Batch … already exists" | Same | Use a new batch number (`B2`, `B3`…) |
| Scan says **COUNTERFEIT** for a pack you just made | The server is on another ledger (`registry: local-chaincode`), or the packs were made on another run of the network (`up.sh` starts a new, empty one) | Check `.env` says `LEDGER=fabric` and restart the server; make new packs |
| Step 11 doesn't turn SUSPECT | Fewer than 6 different phones scanned it **since it was sold** (scans before the sale are shoppers checking, and don't count) | Count the phones after step 8; each must be a different device |
| Nothing works on the day | | Fallback without Fabric: `LEDGER=local-chaincode` in `.env`, `npm run demo:setup`, `npm start`. Same app, same steps; the card then says the record is from a test copy of the contract, not a live network |

## After

Stop the server with Ctrl+C in its window (never by closing the window:
the database may not be saved cleanly). Close the Ubuntu window to stop
Fabric; its ledger is kept for next time.
