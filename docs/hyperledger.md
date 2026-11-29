# The registry on Hyperledger Fabric

The MedTrace chaincode (`src/hyperledger/chaincode`, by subhajit) holds the
registry's rules on the ledger: who may register a drug or batch, a two-step
hand-over (the sender ships, the receiver accepts), dispensing, suspension and
recall. subhajit also wrote the local Fabric network (`npm run hl:up`), CA
enrollment of each business (`network/ca.ts`), the gateway client
(`client/fabric.ts`), staff logins (`src/auth.js`) and the manufacturer and
pharmacy API (`src/routes/`). This page is about how it all fits together.

Needs Node 22.18 or later: the server imports TypeScript files directly.

## Choosing the ledger: `LEDGER`

One setting decides both where **staff actions are written** (the
manufacturer and pharmacy routes) and where a **consumer's scan reads**, so a
pack registered through the API is the pack the scan finds.

| `LEDGER` | Staff actions | Scans read | Needs |
|---|---|---|---|
| `database` (default) | off | MedVerify's own tables (`src/ledger.js`) | nothing |
| `local-chaincode` | the MedTrace chaincode **inside the server** (`src/hyperledger/local-chain.js`) | the same | `npm run build:chaincode` once |
| `fabric` | a real Fabric network, signed as each business (`client/fabric.ts`) | the same, as `medverify-server` | `npm run hl:up` (Docker), and businesses enrolled |

All three are built in `src/ledgers.js`. A chain has the calls subhajit's
client defined: `submit(business, transaction, …args)` returns the
transaction ID, `evaluate(business, transaction, …args)` returns the answer.
The local chain has the same calls and the same errors, so the routes and
their error handling don't change between the two.

The scan's checks never know which ledger they read: the registry gives them
the same records (`getDrug`, `getBatch`, `getUnit`, `getTrail`,
`getCustody`). Every demo sample gives the same verdict from the chaincode as
from the database (`tests/hyperledger.test.js`), PLAN.md's Phase 5 exit
criterion; and `tests/supply-chain.test.js` runs the whole architecture
through the API (below).

**`local-chaincode` is not a blockchain.** It runs the same compiled chaincode,
giving it what a peer would (the caller's organisation and role, the
transaction time, a ledger that keeps every version), and keeps that ledger in
the `chain_writes` table. It has no other organisations, endorsement or
ordering, which is what makes Fabric tamper-evident. It is for developing and
demonstrating without Docker; the app says so in its wording.

## Running it locally (no Docker)

Put `LEDGER=local-chaincode` in `.env` (see `.env.example`); `npm start` and
`npm run seed` read it. Then:

```
npm run build:chaincode   # once, and after the chaincode changes
npm run demo:setup        # the admin, the five businesses and their staff logins
npm run seed              # optional: ready-made demo packs (wipes scans)
npm start
```

Stop the server before `demo:setup` and `seed`: only one program may open
the database.

### The demo's people (`npm run demo:setup`)

| Login | Business | Role | Organisation |
|---|---|---|---|
| `admin` | (none: runs MedVerify) | admin | — |
| `maker` | `mfr-demo-01` Demo Pharma Ltd | manufacturer | Org1MSP |
| `depot` | `dist-pune-01` Pune Medical Distributors | distributor | Org1MSP |
| `chemist` | `pharm-pune-07` Kothrud Pharmacy | pharmacy | Org2MSP |
| `inspector` | `regulator-demo` Demo Drug Controller | regulator | Org3MSP |
| (none) | `medverify-server` | system | Org3MSP |

Every login's password is `medverify-demo`, or `DEMO_PASSWORD` if set. It
refuses to run with `NODE_ENV=production`. Running it again keeps what
exists, and enrolls each business again, so after `hl:down` / `hl:up` wipes
the wallet the identities come back. With `LEDGER=fabric` the network must
be up: each business is enrolled with its organisation's CA.

On the local chain a business acts as the organisation and role the admin
recorded for it in the `businesses` table; there is no CA. On Fabric it signs
with the certificate its organisation's CA issued.

The seed calls the chaincode as each organisation would: the manufacturer
(`Org1MSP:mfr-demo-01`) registers drugs, creates batches and commissions packs
and ships them; the distributor (`Org1MSP:dist-pune-01`) receives and ships on;
the pharmacy (`Org2MSP:pharm-pune-07`) receives and sells; the regulator
(`Org3MSP:regulator-demo`) recalls batch B5590.

## On a real Fabric network

Run on 27 Nov 2026 on Windows 11 with WSL 2 (Ubuntu 24.04), Docker Engine
29.1 inside Ubuntu (no Docker Desktop), Fabric 2.5.16: the whole demo, and the
copy attack, through the API. Writes take about 2 s each (endorsed by the
peers, ordered, committed); scans read in about 0.1 s.

**Once, in Ubuntu** (needs your Ubuntu password):

```
sudo apt-get update
sudo apt-get install -y docker.io docker-compose-v2 jq
sudo usermod -aG docker $USER
```

then `wsl --shutdown` in PowerShell, so the group applies.

**Build the network, in Ubuntu**, from the project folder
(`cd /mnt/c/…/CounterFeitD`). `npm run hl:up` runs the same script, but only
in a shell where Docker is, so on Windows call it directly:

```
bash src/hyperledger/network/up.sh      # first time: downloads Fabric (a few GB)
```

It builds a new network with 3 organisations, channel `medtrace` and the
chaincode on all three, and wipes `wallet/`.

**Keep it running.** WSL shuts Ubuntu down a few seconds after its last window
closes, and the network stops with it (its ledger is kept). Start it again, and
keep it up, with:

```
bash src/hyperledger/network/start.sh   # leaves this window open; close it to stop Fabric
```

It also marks the containers to start whenever Docker does.

**Then on Windows**, with `LEDGER=fabric` in `.env` and the server stopped:

```
npm run demo:setup     # enrolls each business with its organisation's CA, into wallet/
npm start
```

Each business signs its own transactions with its certificate; scans read as
`medverify-server`. The peers' and CAs' ports (7050–11054) reach Windows
through WSL's `localhost` forwarding. `npm run seed` is for the local chain
only: on Fabric, make packs through the app or the API.

## Copied codes: suspension and review

**Off by default.** When the copy check finds a code copied (too many phones,
impossible travel, scanned before it reached its pharmacy), the person
scanning gets SUSPECT, and nothing changes on the ledger. Shoppers scan packs
in the pharmacy before buying, so several phones on one pack there is normal,
and suspending it would block a genuine pack.

With `AUTO_SUSPEND=on` the server also suspends that pack on the ledger,
signed as `medverify-server`, after the person has their answer
(`src/suspensions.js`). The chaincode allows this only for a pack at a
pharmacy or sold. Then:

- A suspended pack scans as **SUSPECT**, never COUNTERFEIT: a copy proves some
  pack is fake, and the person scanning may hold the original. The warning
  says a regulator is reviewing it.
- A regulator lists suspended packs (`GET /suspensions`) and lifts one
  (`POST /suspensions/:hash/lift`, `src/routes/regulator.js`). Packs are
  named by serial hash: the regulator never needs the serial.
- After a lift, the copy check judges only the scans since, so the owner's
  next scan doesn't suspend it again. New copies would.
- The journey in the app shows both steps: "Suspended" and "Suspension lifted".

The ledger is the record. The `suspensions` table only lists them for the
regulator, since the chaincode can't be asked which units are suspended.

## In the app

### Staff (`app/lib/staff/`)

**Staff sign in** on the home screen. Each login acts as its business, and
sees only what that business can do (the server and the chaincode check
again):

| Role | Screens |
|---|---|
| Manufacturer | Register a drug · Create a batch · Make packs (shows their DataMatrix codes to print) · Ship packs · Recall a batch · Look up a pack |
| Distributor | Receive packs · Ship packs · Look up a pack |
| Pharmacy | Receive packs · Sell a pack · Look up a pack |
| Regulator | Suspended packs (lift one) · Recall a batch · Look up a pack |

Shipping and receiving scan any number of packs, then send them in one
ledger transaction. Every write ends with the transaction that recorded it,
or the reason it was refused, often the chaincode's own ("code 1 was not
shipped to you"). Shipping lists who can receive stock (`GET /businesses`,
`src/routes/directory.js`).

The pack labels are drawn on screen with `barcode_widget`; a second phone can
scan them straight off it. They are shown once: only their hashes are on the
ledger.

### Ledger activity

Every staff role has **Ledger activity**: each MedTrace transaction, newest
first, in words ("Kothrud Pharmacy received 3 packs from Pune Medical
Distributors"), with its time, organisation, transaction, block, and **which
organisations' peers endorsed it**. Rejected transactions are marked. No serial
is ever shown: packs are counted.

On Fabric the server reads every block from a peer as `medverify-server`
(`src/hyperledger/blocks.js`): from block 0 the first time, then each new
block as it is committed, and keeps a copy in `ledger_activity`. From each
transaction it decodes the creator's certificate (the business it was issued
to), the endorsements (one per peer that ran the chaincode and signed the same
result), the chaincode event, and the block's validation flag. On 27 Nov every
transaction showed two organisations endorsing, as the default MAJORITY policy
(2 of 3) requires. The local chain records the same events as it commits, with
no blocks or endorsers.

`GET /ledger/activity?limit=50&before=<time>` (`src/routes/activity.js`).
After `up.sh` builds a new network, empty the copy (`DELETE FROM
ledger_activity`, server stopped): its block numbers belong to the old one.

### Consumers


A registered pack's result has a **Supply chain** card: each step from factory
to pharmacy (made, shipped, received, delivered, sold, recalled), its date,
and its ledger transaction. The line under it says where the record is:

- `fabric`: "Recorded on the Hyperledger Fabric blockchain…"
- `local-chaincode`: "Recorded by the MedTrace blockchain contract, running on
  the MedVerify server for testing (not on a live network)."
- `database`: "Recorded in MedVerify's registry database."

The journey comes in the scan response as `registry: { source, trail }`
(`RegistryRef` in `src/contracts/verdict.js`).

## Tests

- `npm run demo:check`: the whole demo against the **running** server, on
  whichever ledger it uses (18 steps, about 25 s on Fabric). Run it before
  presenting; see [demo.md](demo.md).
- `npm run test:chaincode`: subhajit's 14 chaincode tests.
- `tests/hyperledger.test.js` (in `npm test`): the 10 demo samples against the
  chaincode and the database, the journey, the local peer's rules and
  all-or-nothing writes, and reading Fabric's errors.
- `tests/demo-setup.test.js`: the setup script, its re-runs, and its refusals.
- `tests/supply-chain.test.js`: the architecture end to end, through the HTTP
  API on the local chain. Staff of four businesses log in; the manufacturer
  registers a drug and batch and makes labelled packs; a pack scanned before
  it leaves the factory is SUSPECT; the packs are shipped and received to the
  pharmacy; the consumer's scan is GENUINE with the journey; the pharmacy
  sells one; the regulator's recall reaches every pack; and the chaincode
  refuses a pharmacy making batches, receiving packs not shipped to it, and
  selling a recalled pack.
