// Rehearses the demo against the running server, step by step, in about
// 20 seconds: the same steps the presenter does on the phones. Run it just
// before presenting; every line should say ok.
//
//   npm run demo:check                      (the server must be running)
//   npm run demo:check -- http://10.128.11.42:3000
//
// It writes to the ledger, as the demo does: a new drug batch each run (named
// R + a timestamp), so runs never collide and the presenter's packs are untouched.
// Needs the demo logins (npm run demo:setup).

import { DEMO_PASSWORD } from './demo-setup.js';
import { gtin14 } from './seed.js';

const BASE = process.argv[2] ?? `http://localhost:${process.env.PORT ?? 3000}`;
const PASSWORD = process.env.DEMO_PASSWORD ?? DEMO_PASSWORD;
// A product only this check uses, so it never collides with the presenter's.
const GTIN = gtin14('890123456799');

let failures = 0;

async function call(token, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { http: res.status, body: await res.json().catch(() => ({})) };
}

// One step: run it, check it, print one line.
async function step(what, run, expect) {
  const started = Date.now();
  let line;
  let ok;
  try {
    const result = await run();
    const problem = expect(result);
    ok = !problem;
    line = problem ?? 'ok';
  } catch (err) {
    ok = false;
    line = err.message;
  }
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${what.padEnd(50)} ${((Date.now() - started) / 1000).toFixed(1).padStart(5)}s  ${line}`);
}

const recorded = ({ http, body }) => (http < 300 && body.tx_id ? null : `${http} ${body.error ?? ''}: ${body.detail ?? ''}`);
const refused = (status) => ({ http, body }) => (http === status ? null : `expected ${status}, got ${http} ${body.detail ?? ''}`);
const verdictIs = (want) => ({ body }) => (body.verdict === want ? null : `expected ${want}, got ${body.verdict ?? JSON.stringify(body).slice(0, 80)}`);

const health = await call(null, 'GET', '/health').catch((err) => ({ http: 0, body: { detail: err.message } }));
if (health.http !== 200) {
  console.error(`The server at ${BASE} is not answering (${health.body.detail ?? health.http}). Start it with npm start.`);
  process.exit(1);
}

const login = async (username) => {
  const { http, body } = await call(null, 'POST', '/auth/login', { username, password: PASSWORD });
  if (http !== 200) throw new Error(`could not sign in as ${username}: ${body.detail ?? http}. Run npm run demo:setup.`);
  return body.token;
};
let maker; let depot; let chemist; let inspector;
try {
  [maker, depot, chemist, inspector] = await Promise.all(['maker', 'depot', 'chemist', 'inspector'].map(login));
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const batch = `R${Date.now().toString(36).toUpperCase().slice(-7)}`;
let codes = [];
let ledger = null;
const scan = async (code, phone) => (await call(null, 'POST', '/scan', { payload: code, symbology: 'DATA_MATRIX', device_id: phone })).body;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const started = Date.now();

console.log(`Rehearsing the demo against ${BASE}, batch ${batch}\n`);

// The drug may be there from an earlier run; either is fine.
await step('manufacturer registers the drug', () => call(maker, 'POST', '/drugs', {
  gtin: GTIN, brand_name: 'Rehearsal 500', salt: 'Paracetamol', strength: '500 mg', dosage_form: 'Tablet',
}), ({ http, body }) => (http === 201 || /already exists/.test(body.detail ?? '') ? null : `${http} ${body.detail}`));
await step(`manufacturer creates batch ${batch}`, () => call(maker, 'POST', '/batches', {
  batch_id: batch, gtin: GTIN, mfg_date: new Date(Date.now() - 86400000).toISOString().slice(0, 10), expiry_date: '2029-12-31',
}), recorded);
await step('manufacturer makes 3 labelled packs', async () => {
  const r = await call(maker, 'POST', `/batches/${batch}/units`, { count: 3 });
  codes = r.body.units?.map((u) => u.data) ?? [];
  return r;
}, recorded);
await step('a pack scanned at the factory is SUSPECT', async () => ({ body: await scan(codes[2], 'rehearsal-early') }), verdictIs('SUSPECT'));
await step('manufacturer ships to the distributor', () => call(maker, 'POST', '/shipments', { to: 'dist-pune-01', codes }), recorded);
await step('distributor receives', () => call(depot, 'POST', '/receive', { codes }), recorded);
await step('distributor ships to the pharmacy', () => call(depot, 'POST', '/shipments', { to: 'pharm-pune-07', codes }), recorded);
await step('pharmacy receives', () => call(chemist, 'POST', '/receive', { codes }), recorded);
await step('consumer scan is GENUINE, with the journey', async () => {
  const body = await scan(codes[0], 'rehearsal-owner');
  ledger = body.registry?.source ?? null;
  return { body };
}, (r) => verdictIs('GENUINE')(r) ?? (r.body.registry?.trail?.length === 5 ? null : `journey has ${r.body.registry?.trail?.length} steps, not 5`));
await step('6 shoppers check pack 2 on the shelf: GENUINE', async () => {
  let body;
  for (let i = 1; i <= 6; i++) {
    body = await scan(codes[1], `rehearsal-shopper-${i}`);
    await pause(400); // let each scan be saved before the next
  }
  return { body };
}, verdictIs('GENUINE'));
await step('pharmacy sells it', () => call(chemist, 'POST', '/dispense', { code: codes[0] }), recorded);
await step('a pharmacy may not create batches', () => call(chemist, 'POST', '/batches', {
  batch_id: `${batch}X`, gtin: GTIN, mfg_date: '2026-01-01', expiry_date: '2029-12-31',
}), refused(403));
await step('nobody receives packs not shipped to them', () => call(depot, 'POST', '/receive', { codes: [codes[1]] }), refused(422));
// Phones count from the sale: the consumer's scan above was before it.
await step('after the sale, copies on 6 phones: SUSPECT', async () => {
  let body;
  for (let i = 1; i <= 6; i++) {
    body = await scan(codes[0], `rehearsal-copy-${i}`);
    await pause(400); // let each scan be saved before the next, as phones would
  }
  return { body };
}, verdictIs('SUSPECT'));
// Many phones is a warning to the person scanning, not a change on the ledger:
// shoppers scan packs in the pharmacy before buying, so the server suspends
// nothing by itself (unless started with AUTO_SUSPEND=on).
await step('the ledger still shows it sold, not suspended', async () => {
  await pause(1500); // anything the server did after the scans has landed by now
  return call(inspector, 'POST', '/units/lookup', { code: codes[0] });
}, ({ body }) => (body.unit?.status === 'DISPENSED' ? null : `status is ${body.unit?.status}`));
await step('regulator recalls the batch', () => call(inspector, 'POST', `/batches/${batch}/recall`, { reason: 'Rehearsal recall' }), recorded);
await step('every pack of it now scans SUSPECT', async () => ({ body: await scan(codes[1], 'rehearsal-other') }), verdictIs('SUSPECT'));
await step('a made-up code is COUNTERFEIT', async () => ({
  body: await scan(codes[1].replace(/21[2-9A-Z]{12}$/, '21ZZZZZZZZZZZZ'), 'rehearsal-fake'),
}), verdictIs('COUNTERFEIT'));

console.log(`\nLedger: ${ledger ?? 'unknown'}. ${((Date.now() - started) / 1000).toFixed(0)} s.`);
console.log(failures ? `${failures} step${failures > 1 ? 's' : ''} failed: fix before presenting.` : 'Every step worked: ready to present.');
process.exitCode = failures ? 1 : 0;
