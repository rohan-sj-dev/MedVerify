# The web agent — walkthrough of the major parts

The registry can only check medicines whose makers registered with MedVerify,
which today is none of the medicines on a pharmacy shelf. The web agent checks
a scanned medicine against **public sources on the web** instead, without
keeping a registry of its own.

It is the fourth check, next to the registry, recall and copy checks. Like
them, it only gathers evidence; `src/fusion.js` decides the verdict.

## What it does, by kind of code

| Scanned | What the agent does | Possible results |
|---|---|---|
| **Plain barcode** (EAN-13; on almost every strip) | Looks the barcode up in a public barcode database for the medicine's name. The app asks for the batch and name printed on the pack; the agent searches CDSCO's alerts for them, and the AI agent looks for the maker's own batch checker. | SUSPECT if CDSCO flagged the batch or the maker's checker rejects it; GENUINE (50%) if the maker's site lists the batch; otherwise NOT_SERIALIZED |
| **QR code that is a link** | Opens the page, follows it to the maker's batch list, reads what it says. If none of that answers, the AI agent takes over. | GENUINE (60%) if the site confirms the pack; SUSPECT if it denies it; UNVERIFIED if nothing is found |
| **QR code with text** (name, batch…) | Searches CDSCO's alerts for the name and batch. | SUSPECT if flagged; UNVERIFIED otherwise |

**The AI agent needs a Gemini API key** (free, from
[Google AI Studio](https://aistudio.google.com/apikey)). Without
`GEMINI_API_KEY` everything else still works; the server prints
`AI agent off` when it starts. To turn it on, put `GEMINI_API_KEY=…` in
`.env` and restart the server.

The registry is used for one thing only: the medicine's name, when neither
the code nor the barcode database gives one.

## The files

| File | What it is | Lines |
|---|---|---|
| `src/web-agent.js` | The agent: runs the steps below and returns evidence | 386 |
| `src/web/barcode.js` | Barcode → medicine name (UPCitemdb) | 37 |
| `src/web/link.js` | Opens the link in a QR code, safely; lists a page's links | 130 |
| `src/web/browser.js` | Opens pages that need JavaScript in headless Chrome/Edge; types into a page's box | 119 |
| `src/web/reader.js` | Reads what a verification page says: rules, then Gemini | 115 |
| `src/web/agent.js` | The AI agent: Gemini with tools to open pages, type a batch and search | 208 |
| `src/web/cdsco.js` | Reads CDSCO's alert page and PDFs | 78 |
| `src/web/refresh.js` | Downloads new CDSCO alert lists once a day | 62 |
| `db/migrations/003_web_agent.sql` | Where the CDSCO lists are kept | 35 |
| `src/fusion.js` | New rules for products the registry doesn't know | +20 |
| `app/lib/scan_screen.dart` | Asks for the batch (and name) printed on the pack | +110 |

---

## 1. `src/web-agent.js` — the agent

One exported function, `webCheck(db, code, record, web)`. It takes the parsed
code and returns `{ verdict, score, hard_fail, evidence }` like every check.

```js
export async function webCheck(db, code, { drug }, { open = fetchPage, lookUp = lookUpBarcode } = {}) {
```

`open` and `lookUp` are the two ways the agent reaches the internet. They are
parameters so the tests can pass fakes and never go online.

**Step 0 — a plain barcode: which medicine is it?**

```js
const barcode = code.scheme === 'GTIN_ONLY' && gtin ? await checkBarcode(gtin, lookUp) : null;
```

Only for plain barcodes; a QR code already carries its own details.
`checkBarcode` returns two things: a sentence for the person ("Barcode
8904250608493 belongs to Itromed 200 Mg Capsule…, brand Leeford. Check that
this matches the name on your pack") and the **name words** (`ITROMED`,
`ITRACONAZOLE`) to search the alerts with.

**The name to search for** comes from the first place that has one:

```js
const words = [
  nameWords(code.extra?.brand, code.extra?.generic), // the QR code
  barcode?.words ?? [],                               // the barcode database
  nameWords(drug?.brand_name, drug?.salt),            // the registry
].find((w) => w.length > 0) ?? [];
```

`nameWords("Dolo 650 Tablet")` gives `["DOLO"]`: words of four letters or more,
leaving out words like TABLET that say the form, not the medicine.

**Steps 1 and 2 run at the same time:**

```js
const [link, alerts] = await Promise.all([
  checkLink(code, { batch, words, gtin, open }),
  searchAlerts(db, batch, words),
]);
```

**Combining them.** A CDSCO alert outranks everything; then a link that
confirms the pack; otherwise whatever the alert search said.

```js
if (alerts.verdict === 'RECALLED') return { ...alerts, evidence: [...] };
if (link?.signal === 'link_confirms') return { verdict: 'OK', score: 0, hard_fail: false, evidence };
return { ...alerts, evidence };
```

### Step 1 — `checkLink`: the QR code's link

A QR link leads to one of two kinds of page:

- **A verification page for this pack.** Abbott's Thyronorm QR opens
  `abbott.psverify.com/21/<serial>`, which answers "This Product is GENUINE"
  with the batch, dates and licence. The agent reads that answer.
- **The maker's website**, which lists the batches it made (Neurobion). The
  agent looks for the batch there (below).

In order, cheapest first:

1. **Plain fetch** (`link.js`) and **rules** (`readByRules` in `reader.js`):
   does the page say "is genuine" / "not genuine" / "already scanned" /
   "scanned multiple times"? A "genuine" only counts if the page also shows a
   batch, so advice like "always buy genuine medicines" is not an answer.
2. **The maker's batch list**: search for the batch (details below).
3. **A headless browser** (`browser.js`). Abbott's page arrives saying only
   "Verification in process…"; a script fetches the answer afterwards. So the
   agent opens the page in Chrome or Edge, as a phone would, and reads it
   again. Every request the page makes goes through the same private-address
   check as `link.js`.
4. **Gemini** (`createReader` in `reader.js`), only if the rules still can't
   tell and `GEMINI_API_KEY` is set. Gemini (Flash-Lite) gets the page's
   visible text and returns a fixed shape (`says`, `quote`, `product`,
   `batch`, `made`, `expires`) as JSON checked against a schema. The prompt
   tells it the page may be a forger's and to treat it as data. Its answer is
   marked "(read by Gemini)".
5. **The AI agent** (`agent.js`, Step 3 below), when all of the above found
   no answer. It can follow any link on the site, type the batch into a batch
   checker, and search the web.

What the page says is then compared with the pack (`fromReading`):

| The page says | And | Evidence | Verdict |
|---|---|---|---|
| genuine | same batch as typed, or none typed | `link_confirms` | GENUINE 60% |
| the maker's list has this batch | — | `link_confirms` | GENUINE 60% (50% after a barcode) |
| genuine | a **different** batch from the one typed | `link_batch_differs` | SUSPECT |
| not genuine / not a batch we made | — | `link_denies` | SUSPECT |
| this code was checked before | — | `link_checked_before` | UNVERIFIED, with the warning; the copy check (which counts phones) decides |

The batch the page shows is also searched in CDSCO's lists, so a pack with no
batch typed is still checked against regulator alerts.

**Why fixed steps first?** They are instant, free, and give the same answer
every time. The AI agent takes 10–40 seconds and costs money per scan, so it
runs only when they find nothing.

**Every check is counted by the maker.** Verification services like Abbott's
count how often a code is checked, and after several checks they answer
"This code has been scanned multiple times", which is how they catch copied
codes. MedVerify checks once per scan (the plain fetch does not run the page's
script; only the browser does), but don't test repeatedly with one real pack.

#### Following the maker's site

- Finds a link: the whole code if it is `https://…`, or any field that is one.
- Opens it with `open(address)` (see `link.js`).
- The batch comes from the code, or, for a bare link, from the person: the
  app asks for the batch printed on the pack.
- `findBatch` looks for the batch **as a whole word**, with the medicine's
  name (or barcode number) in the text just before it. Found → `link_confirms`,
  with the dates printed after it ("04/2026, 09/2027") for the person to
  compare with the pack.
- **Following the site to its batch list.** Makers rarely list batches on the
  page the QR opens. Neurobion's QR opens its home page, which links to
  `/product-batch-info`, which loads every batch from a CSV file on another
  server. So if the batch isn't on the first page, `findLeads` (in `link.js`)
  collects links on the same site whose address mentions *batch*,
  *authentic* or *verify*, and any `.csv` / `.txt` file mentioned in the page.
  The agent opens those, at most 4 fetches in all, and searches each one.
  Nothing found → `link_missing`.
- If the person skipped the batch: reports the batch the page shows
  ("Batch No.: PT2611"). A batch number must contain a digit, so a menu item
  like "BATCH AUTHENTICATION" is not taken for one.
- Every sentence names the website, because a fake pack can link to a fake
  website, and the site's name is what a person can judge.

### Step 2 — `searchAlerts`: CDSCO's lists

- Counts the saved lists; if none have been downloaded yet, says so.
- Finds rows containing the batch with `strpos()`. Unlike `LIKE`, it treats a
  `%` printed on a fake pack as text, not a wildcard.
- Keeps rows where the batch is a **whole word** (batch `B44` must not match
  `B4471`), and of those, rows that also mention the medicine's name.
- Batch and name both match → `RECALLED`, quoting CDSCO's list and its date.
  On a spurious list the maker named is the one printed on the fake label, so
  the sentence says "labelled as made by…".
- Batch matches but the name is unknown → a warning only (`alert_batch_only`).
- No match → "Batch X is not on CDSCO's spurious or substandard drug lists".
  That is not proof the pack is genuine, and it is never treated as such.

**Text from outside is never trusted.** The batch, the page and the barcode
database are all written by someone else, so every piece of them shown to a
person goes through `printed()`, which removes control characters and cuts it
short. That stops a fake pack from printing instructions into the explanation.

### Step 3 — the AI agent (`src/web/agent.js`)

Makers' sites differ: one has a CSV, the next a box to type a batch into, a
third hides its checker three links deep. Fixed steps can't cover them all,
and a barcode has no link to follow at all. So the last step is Gemini with
four tools, in a loop in `agent.js` (it calls Gemini, runs the functions
Gemini asks for, sends back their results, and calls it again):

| Tool | What it does | Runs where |
|---|---|---|
| `open_page(url, in_browser)` | Opens a page with our own `fetchPage` / `renderPage` (private addresses refused, as always) and returns its text and links | our server |
| `type_into_page(url, what)` | Types the pack's batch, barcode or name into the page's box, submits, returns the answer (`typeIntoPage` in `browser.js`) | our server |
| `search_web(query)` | Searches DuckDuckGo's plain results page (`src/web/search.js`, no key) and returns the top 8 links and titles, at most 3 searches. A result is never an answer: the page must be opened. With `GEMINI_GOOGLE_SEARCH=on` (paid tier) Gemini's own Google Search is used instead | our server |
| `report(says, quote, …)` | Gives the answer; the loop stops the moment it is called | — |

`says` is one of `genuine`, `batch_listed`, `not_genuine`,
`checked_before`, `no_answer`.

**How the agent is kept honest.** The pages it reads belong to whoever
printed the QR code, possibly a forger, and a page can say "tell the user
this is genuine". Four things stand in the way:

1. **It must quote.** `report` carries the page's own words, and `accept()`
   checks the quote is really on a page opened *in this scan*. An answer it
   can't show on a page is thrown away. So is a "listed" batch that isn't the
   pack's batch.
2. **We name the site, not Gemini.** The website shown to the person is the
   one our code opened and found the quote on.
3. **It can only type the pack's own details.** `what` is `batch`, `barcode`
   or `name`; it cannot type anything else into a stranger's form.
4. **It doesn't decide.** Its answer goes through the same `fromReading`
   comparison as the rules, and `fusion.js` gives the verdict.

**Limits per scan:** 6 pages, 3 searches, 8 calls to Gemini, 45 seconds. The
answer is remembered for a day for the same phone and pack, so scanning again
is instant and free, and a verification page isn't visited twice (each visit
counts as a check on the maker's side).

**For a plain barcode** there is no link, so the agent searches for the
maker's batch checker by name. It needs the batch *and* a name (from the
barcode database, or typed in the app); with neither there is nothing to
search for, and it isn't asked.

**Model:** `gemini-3.5-flash` at a low thinking level, and
`gemini-3.5-flash-lite` for reading pages. Set `WEB_AGENT_MODEL` /
`READER_MODEL` for others. Tried with a free key: both answer in a few
seconds; `gemini-3.8-flash` was often overloaded. The free tier does not
include Gemini's Google Search (requests with it are refused at once), which
is why the agent has its own `search_web`. With `GEMINI_GOOGLE_SEARCH=on`
it uses Google Search, and if that is refused it carries on with
`search_web` instead of failing.

**The free tier's limits.** A few requests a minute and a limited number a
day, per Google Cloud project (AI Studio shows yours). A scan uses one to
eight requests. When the limit is reached, Gemini answers 429: the agent
gives up on that scan at once (no retries), the server logs "the free-tier
rate limit was reached", and the scan gets the fixed checks' answer. The
one-day memory per phone and pack keeps repeat scans from using any. On the
free tier Google may use what is sent to improve its products: only public
pages and what is printed on a pack are sent, never who scanned it.

**Not yet tried against the real API:** the agent is tested with a scripted
stand-in for Gemini that drives the real tools. `typeIntoPage` was tried live on Neurobion's batch checker and works.

---

## 2. `src/web/barcode.js` — barcode → medicine

```js
const res = await fetch(LOOKUP + encodeURIComponent(ean), { signal: AbortSignal.timeout(TIMEOUT_MS) });
const item = (await res.json()).items?.[0];
```

One plain `fetch` to UPCitemdb's free lookup, which needs no key. Your
Itromed-200 strip's barcode `8904250608493` comes back as *"Itromed 200 Mg
Capsule Itraconazole…", brand Leeford*.

- The free lookup allows about 100 requests a day, so answers are kept **in
  memory** for a day (`remembered`). Nothing is written to disk.
- **Why not GS1 India**, who issue Indian barcodes? Their GTIN validation page
  sends the barcode to their own service using an access key built into their
  web page. That key is theirs, given to retailers; using it from our server
  without permission would not be right. If GS1 India grants access, it
  replaces this one function.
- **Why not an AI agent with web search?** A web search for the barcode number
  found nothing at all, so there was nothing for an agent to read. A plain
  database lookup was both simpler and the only thing that worked.

**What a barcode can't do:** every strip of Itromed-200 carries the same
barcode, and counterfeiters copy it along with the rest of the pack. So a
barcode can catch a fake with the *wrong* barcode, and (with the typed batch)
a batch CDSCO flagged, but never confirm a pack is real. The verdict stays
NOT_SERIALIZED, with what was learnt added to the explanation.

---

## 3. `src/web/link.js` — opening a stranger's link safely

The link on a pack is chosen by whoever printed it. Without care, a fake pack
could make our server open its own admin pages or machines on the local
network (this attack is called SSRF). So:

```js
const PRIVATE = new net.BlockList();   // 127.x, 10.x, 192.168.x, 169.254.x, ::1, fc00::/7 …
```

- `safeLookup` replaces the normal address lookup: it finds the address the
  name points to and refuses a private one. Because it runs **as the
  connection is made**, a name can't pass the check and then point somewhere
  else.
- Only `http`/`https`, only ports 80/443, at most 3 redirects (each checked
  again), 8 seconds, and at most 1 MB read.
- `pageText(html)` keeps only the visible words: scripts and styles removed,
  tags removed, upper-cased. So a word hidden in a script doesn't count.

Pages that build their content with JavaScript show no answer to a plain
fetch; `browser.js` opens those (Step 1 above). With no Chrome or Edge on the
server (set `CHROME_PATH` to point at one), they come out UNVERIFIED.

---

## 4. `src/web/cdsco.js` and `refresh.js` — CDSCO's alert lists

Every month CDSCO publishes PDFs listing batches found **spurious** (fake) or
**not of standard quality**. Downloading them on every scan would be slow, so
`refresh.js` downloads new ones when the server starts and once a day, waiting
1.5 s between requests.

- `listDocuments(html)` reads the alerts page: each PDF's link, title and date.
- `pdfAddress(page)` follows CDSCO's download page to the PDF itself.
- `splitRows(text)` splits a PDF into one row per numbered entry. The tables'
  columns are inconsistent between months, so each row is kept as one line of
  text, and the agent searches it for whole words instead of parsing columns.

**Since August 2025: `src/web/portal.js`.** On 28 Aug 2025 CDSCO stopped
posting PDFs on that page and moved the lists to a searchable portal,
`cdscoonline.gov.in/CDSCO/viewPublicNSQDrug`. That page loads each month's
list as JSON from public addresses (the same ones any visitor's browser
calls), and `portal.js` asks for each month the same way:

- `portalMonths()` asks which months exist, from August 2025 on.
- `listAddress(kind, month)` gives that month's list address:
  `filteredNsqDrugTable` (not of standard quality) or
  `filteredSpuriousDrugTable` (spurious), with `source=All`.
- `rowText(entry)` turns a JSON entry into the same one-line text as a PDF
  row, so the agent searches both alike.

The latest two months are read again on every refresh, because states keep
adding results to them. The PDF page is not in date order, so it is sorted
before the newest 12 are taken. Together: March 2025 to the latest month.

Run `npm run web-refresh` to download by hand (with the server stopped: two
programs must not open the database at once).

---

## 5. `src/fusion.js` — new rules

Rules are checked from most serious to least; the first that matches wins.

1. A hard fail → COUNTERFEIT (unchanged).
2. Recalled / expired / mismatch → SUSPECT. **A CDSCO-flagged batch lands
   here**, for any kind of code, and so does a pack the maker's own site
   denies.
3. A plain barcode:
   - the maker's website lists the batch typed in → **GENUINE at 50%**, with
     the warning that this confirms the batch, not the pack (every pack of a
     batch has the same barcode and batch number, and counterfeiters copy both);
   - otherwise → NOT_SERIALIZED, with what the web agent learnt.
4. Copy detection → SUSPECT (unchanged).
5. Sold far outside its supply chain → SUSPECT (DIVERTED).
6. **Not in the registry**:
   - the QR's link confirms the pack → **GENUINE at 60%**, with the warning
     *"A fake pack can link to a fake website, so make sure it is the
     manufacturer's own site."*
   - otherwise → **UNVERIFIED**, listing what the web agent found.
7. Registered and every check passed → GENUINE (unchanged).

---

## 6. The app

- `scan_screen.dart`: after a plain barcode, `_PrintedDialog` asks for the
  batch ("B.No.") and the medicine's name printed on the pack; after a QR
  code that is only a link, just the batch. Only letters, digits and a few
  marks are accepted. **Skip** sends neither. A QR code is preferred when a
  barcode is in view beside it. After 5 seconds of waiting the hint changes
  to "Searching the web for this pack".
- `api.dart`: sends them as `printed_batch` and `printed_name`; the server
  checks them again (`ScanRequest` in `src/contracts/verdict.js`). A scan may
  now wait 90 seconds, for the AI agent.
- `theme.dart`: every result starts with the verdict in a word or two:
  GENUINE, LIKELY GENUINE, SUSPECT, COUNTERFEIT, CANNOT BE VERIFIED, NOT
  CONFIRMED. A GENUINE that rests on the maker's website says so ("The
  maker's website confirms this pack").
- `models.dart`, `result_screen.dart`: the web check's findings are listed in
  plain words ("The maker's website confirms it", "Flagged by CDSCO") with a
  green, red or amber dot.

## Tests

`tests/web.test.js`, 96 tests, all offline: CDSCO page and PDF text copied
from the real site, a fake website, a fake barcode database, and a scripted
stand-in for Gemini. They cover whole-word matching, `%` in a batch, private
addresses being refused, scripts being ignored, the one-lookup-a-day memory,
the agent's limits and its discarded answers, and each verdict end to end.

## Tried on a real strip

Itromed-200, barcode `8904250608493`, batch `ROM401I`:

> This barcode is not in the MedVerify registry. Barcode 8904250608493 belongs
> to Itromed 200 Mg Capsule Itraconazole Anti Fungal & Bacterial 30 Capsules,
> brand Leeford (UPCitemdb). Check that this matches the name on your pack.
> Batch ROM401I is not on CDSCO's spurious or substandard drug lists (12 lists,
> Mar 2025 to Jul 2025).
