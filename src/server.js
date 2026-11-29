// The HTTP API the app talks to.
//
//   GET  /health      is the server up?
//   POST /parse       read a code without verifying it
//   POST /scan        verify a pack against the registry  (the real thing)
//   GET  /mock/scan   example verdicts for the app's example screens
//   /auth/*, /admin/*  logins and accounts (src/routes/auth.js)
//   /drugs, /batches, /shipments  manufacturer (src/routes/manufacturer.js)
//   /receive, /dispense, /units    pharmacy (src/routes/pharmacy.js)
//   /suspensions                   regulator (src/routes/regulator.js)
//   /businesses                    who stock can go to (src/routes/directory.js)
//   /ledger/activity               what happened on the ledger (src/routes/activity.js)

import express from 'express';

import { ParseRequest, ParseResponse, ScanRequest, ScanVerdict } from './contracts/verdict.js';
import { openDatabase } from './db.js';
import { HttpError } from './errors.js';
import { CASES, fixture } from './fixtures/verdicts.js';
import { FabricError } from './hyperledger/client/fabric.ts';
import { SERVER_BUSINESS, ledgerFromEnv } from './ledgers.js';
import { narratorFromEnv } from './narrator.js';
import { ParseError, isoDate, parseCode, serialHash } from './parsers/index.js';
import { authRoutes } from './routes/auth.js';
import { activityRoutes } from './routes/activity.js';
import { directoryRoutes } from './routes/directory.js';
import { manufacturerRoutes } from './routes/manufacturer.js';
import { pharmacyRoutes } from './routes/pharmacy.js';
import { regulatorRoutes } from './routes/regulator.js';
import { suspender } from './suspensions.js';
import { VerificationUnavailable, createVerifier } from './verify.js';
import { webAgentFromEnv } from './web/agent.js';
import { browserPath, closeBrowser, renderPage, typeIntoPage } from './web/browser.js';
import { fetchPage } from './web/link.js';
import { readerFromEnv } from './web/reader.js';
import { refreshAlerts } from './web/refresh.js';

export const DEV_SALT = 'dev-only-salt-change-me';
const SERIAL_SALT = process.env.SERIAL_SALT ?? DEV_SALT;

// zod's error list, as short "field: problem" strings.
const problems = (error) => error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);

// Without `verify`, POST /scan answers 503 — parsing and the example screens still work.
// Without `db`, there are no logins. `enroll` gets a new business its Fabric identity.
// Without `ledger` ({ submit, evaluate }), there are no ledger routes.
export function buildServer({ verify = null, db = null, enroll = null, ledger = null, log = console } = {}) {
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  if (db) app.use(authRoutes({ db, enroll }));
  if (db && ledger) {
    app.use(manufacturerRoutes({ db, ledger, salt: SERIAL_SALT }));
    app.use(pharmacyRoutes({ db, ledger, salt: SERIAL_SALT }));
    app.use(regulatorRoutes({ db, ledger }));
    app.use(directoryRoutes({ db }));
    app.use(activityRoutes({ db, ledger }));
  }

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      phase: 4,
      dev_salt_in_use: SERIAL_SALT === DEV_SALT,
      verification: verify ? 'ready' : 'unavailable',
      cases: CASES,
    });
  });

  // Read a code without verifying it. The raw serial never leaves the server, only its hash.
  app.post('/parse', (req, res) => {
    const body = ParseRequest.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'invalid_request', detail: problems(body.error) });

    try {
      const code = parseCode(body.data.payload, body.data.symbology);
      return res.json(ParseResponse.parse({
        scheme: code.scheme,
        symbology: code.symbology,
        gtin: code.gtin,
        batch: code.batch,
        expiry: isoDate(code.expiry),
        mfg_date: isoDate(code.mfgDate),
        serial_present: code.serial !== null,
        serial_hash: serialHash(code, SERIAL_SALT),
        unit_level: code.unitLevel,
        extra: code.extra,
        warnings: [...code.warnings],
      }));
    } catch (err) {
      if (err instanceof ParseError) return res.status(422).json({ error: err.name, detail: err.message });
      throw err;
    }
  });

  // Verify a pack. 422 if the code can't be read, 503 if the registry can't be — never a guess.
  app.post('/scan', async (req, res) => {
    const body = ScanRequest.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'invalid_request', detail: problems(body.error) });
    if (!verify) return res.status(503).json({ error: 'verification_unavailable', detail: 'No registry is configured.' });

    try {
      const { verdict, save } = await verify(body.data);
      res.json(verdict);
      save().catch((err) => log.error('could not save the scan:', err)); // after replying
    } catch (err) {
      if (err instanceof ParseError) return res.status(422).json({ error: err.name, detail: err.message });
      if (err instanceof VerificationUnavailable) {
        log.error(err.message, err.cause ?? '');
        return res.status(503).json({ error: 'verification_unavailable', detail: 'Verification is unavailable right now. Try again shortly.' });
      }
      throw err;
    }
  });

  // Example verdicts for the app's example screens. Not used when scanning.
  app.get('/mock/scan', (req, res) => {
    const requested = req.query.case ?? 'genuine';
    if (!CASES.includes(requested)) {
      return res.status(404).json({ error: 'unknown_case', detail: `unknown case '${requested}'`, cases: CASES });
    }
    return res.json(ScanVerdict.parse(fixture(requested)));
  });

  app.use((_req, res) => res.status(404).json({ error: 'not_found' }));

  // Express recognises an error handler by its four arguments.
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_json', detail: 'body is not valid JSON' });
    }
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, detail: err.message });
    if (err instanceof ParseError) return res.status(422).json({ error: err.name, detail: err.message });
    if (err instanceof FabricError) {
      if (err.status >= 500) log.error(err.message, err.cause ?? '');
      const code = { 404: 'not_found', 409: 'conflict', 422: 'rejected', 503: 'ledger_unavailable' }[err.status] ?? 'ledger_error';
      return res.status(err.status).json({ error: code, detail: err.status === 500 ? 'ledger error' : err.message });
    }
    log.error(err);
    return res.status(500).json({ error: 'internal_error' });
  });

  return app;
}

// With LEDGER=database a business can't be given a ledger identity.
const noLedger = async () => {
  throw new Error('there is no ledger to enroll it on: start the server with LEDGER=local-chaincode or fabric');
};

// Runs only when started with `node src/server.js`, not when a test imports this file.
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  const db = await openDatabase(process.env.DB_DIR ?? '.data/pglite');
  const narrator = narratorFromEnv();
  // The web agent opens pages that need JavaScript in Chrome or Edge, if this machine has one.
  // If an API key is set, Claude reads the pages its rules can't, and an AI agent
  // (Claude with a browser) takes over when the fixed steps find no answer.
  const reader = readerFromEnv();
  const render = browserPath() ? renderPage : null;
  const agent = webAgentFromEnv({ open: fetchPage, render, type: render ? typeIntoPage : null });
  // The registry: the database, or the MedTrace chaincode (LEDGER, see src/ledgers.js).
  // With a chaincode, staff actions are written there and scans read from there.
  const ledger = await ledgerFromEnv(db);
  // On Fabric, keep a copy of the ledger's events for the app's activity screen:
  // every block, from the first, then each new one. (The local chain records its own.)
  let stopFollowing = () => {};
  if (ledger.kind === 'fabric') {
    const { network } = await import('./hyperledger/client/fabric.ts');
    const { followBlocks } = await import('./hyperledger/blocks.js');
    stopFollowing = await followBlocks({ db, network: () => network(process.env.LEDGER_READER ?? SERVER_BUSINESS) });
  }
  // Off by default: shoppers scan a pack in the pharmacy before buying it, so
  // many phones on one pack is normal there, and suspending it would wrongly
  // block a genuine pack. AUTO_SUSPEND=on suspends a pack whose code looks
  // copied on the ledger, for a regulator to review (src/suspensions.js).
  const onCopied = ledger.chain && process.env.AUTO_SUSPEND === 'on' ? suspender({ db, chain: ledger.chain }) : null;
  const verify = createVerifier({ db, narrator, salt: SERIAL_SALT, web: { render, reader, agent }, ledger: ledger.registry, onCopied });
  console.log(`web agent: browser ${browserPath() ?? 'none (set CHROME_PATH)'} · pages read by ${reader.usesClaude ? 'rules, then Claude' : 'rules only'}`
    + ` · AI agent ${agent ? 'on' : 'off (set ANTHROPIC_API_KEY)'}`);

  const { rows } = await db.query('SELECT count(*)::int AS units FROM units');
  console.log(`registry: ${ledger.kind}${ledger.kind === 'database' ? ` (${rows[0].units} units)` : ''} · explanations: ${narrator.source}`);
  if (ledger.kind === 'database' && rows[0].units === 0) console.warn('registry is empty — stop the server and run `npm run seed`');
  if (!ledger.chain) console.log('staff routes (manufacturer, pharmacy) are off: they need LEDGER=local-chaincode or fabric');

  const port = Number(process.env.PORT ?? 3000);
  const server = buildServer({ verify, db, enroll: ledger.chain?.enroll ?? noLedger, ledger: ledger.chain }).listen(port, '0.0.0.0', () => {
    console.log(`medverify gateway listening on http://0.0.0.0:${port}`);
  });

  // The web agent's copy of CDSCO's alerts: refresh now and then daily, in the
  // background, so scanning never waits for it. WEB_AGENT=off skips this.
  if (process.env.WEB_AGENT !== 'off') {
    const refresh = () =>
      refreshAlerts(db, { log: { log() {} } })
        .then((r) => console.log(`web agent: ${r.read} new alert lists (${r.rows} rows)${r.failed.length ? `, ${r.failed.length} failed` : ''}`))
        .catch((err) => console.warn(`web agent: could not reach CDSCO (${err.message})`));
    refresh();
    setInterval(refresh, 24 * 60 * 60 * 1000).unref();
  }

  // Close cleanly on Ctrl+C: PGlite saves to disk, and Fabric connections should be closed.
  process.on('SIGINT', () => server.close(() => closeBrowser().then(stopFollowing).then(ledger.close).then(() => db.close()).finally(() => process.exit(0))));
}
