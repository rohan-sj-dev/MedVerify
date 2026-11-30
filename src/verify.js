// Verifies one scanned pack. This is everything behind POST /scan:
//
//   read the code -> look it up -> run the checks -> decide -> explain
//
// If the registry cannot be read there is no verdict at all, because
// answering without having checked is worse than not answering.

import { randomUUID } from 'node:crypto';

import { anomalyCheck } from './anomaly.js';
import { ledgerCheck, recallCheck } from './checks.js';
import { AgentResult, ScanVerdict } from './contracts/verdict.js';
import { isoDay } from './format.js';
import { fuse } from './fusion.js';
import { databaseLedger } from './ledgers.js';
import { parseCode, serialHash } from './parsers/index.js';
import { webCheck } from './web-agent.js';

export class VerificationUnavailable extends Error {}

// web: how the web agent reaches the internet ({ open, lookUp, render, reader, agent }). Tests pass fakes.
// ledger: where the registry is read (src/ledgers.js); the database unless given.
// onCopied: called after a scan whose code looks copied, with the pack registered
// (src/suspensions.js suspends it on the ledger). None: nothing is done.
export function createVerifier({ db, narrator, salt, now = () => new Date(), web = {}, ledger = databaseLedger(db), onCopied = null }) {
  return async function verify({ payload, symbology, location = null, device_id = null, printed_batch = null, printed_name = null }) {
    let code = parseCode(payload, symbology); // throws ParseError if the code is unreadable
    // A plain barcode or a bare link carries no batch; the person may have typed the one printed on the pack.
    if (code.batch === null && printed_batch) code = { ...code, batch: printed_batch.toUpperCase() };
    const hash = serialHash(code, salt); // null when the code has no serial
    const scannedAt = now();

    // 1. Look the pack up once, so every check sees the same record.
    let record;
    try {
      record = await lookUp(ledger, code, hash);
    } catch (err) {
      throw new VerificationUnavailable('the registry could not be read', { cause: err });
    }

    // 2. Run the four checks at the same time. The anomaly check also needs
    //    this scan itself: where and when it happened, and on which phone.
    const thisScan = { at: scannedAt.getTime(), lat: location?.lat ?? null, lon: location?.lon ?? null, phone: device_id };
    const results = await Promise.all([
      runCheck('ledger', () => ledgerCheck(code, record, isoDay(scannedAt))),
      runCheck('recall', () => recallCheck(db, code, record)),
      runCheck('anomaly', () => anomalyCheck(db, code, record, thisScan, hash)),
      // A drug registered on our own ledger is answered by the ledger: the AI
      // web agent (slow, and limited per day) is only for packs that are not.
      runCheck('web', () => webCheck(db, code, record, { ...web, agent: record.drug ? null : web.agent, phone: device_id, name: printed_name })),
    ]);
    if (results[0].verdict === 'ERROR') throw new VerificationUnavailable('the registry check failed');

    // 3. Decide the verdict, then explain it.
    const decision = fuse(results, { scheme: code.scheme, unitLevel: code.unitLevel });
    const drug = record.drug
      ? { gtin: record.drug.gtin, brand: record.drug.brand_name, salt: record.drug.salt, strength: record.drug.strength,
          form: record.drug.dosage_form, narrow_therapeutic_index: record.drug.narrow_therapeutic_index }
      : { gtin: code.gtin };
    const batch = record.batch
      ? { id: record.batch.batch_id, expiry: record.batch.expiry_date, mfg_date: record.batch.mfg_date, status: record.unit?.status ?? null }
      : {};

    const narrative = await narrator.narrate({
      verdict: decision.verdict,
      unitLevel: code.unitLevel,
      drug,
      batch,
      reason: decision.decidedBy?.evidence[0],
      evidence: results.flatMap((r) => r.evidence),
      warnings: decision.warnings,
    });

    // 4. Shape the answer exactly as the contract says (throws if it does not fit).
    const verdict = ScanVerdict.parse({
      scan_id: randomUUID(),
      verdict: decision.verdict,
      confidence: decision.confidence,
      unit_level: code.unitLevel,
      drug,
      batch,
      agents: results,
      narrative,
      alternatives: [], // Phase 6
      warnings: decision.warnings,
      // The pack's journey, from whichever ledger holds it.
      registry: record.unit ? { source: ledger.kind, trail: record.trail } : null,
      scanned_at: scannedAt.toISOString(),
    });

    // The server sends the verdict first, then calls save() — logging never slows the answer.
    // Every scan is kept, even unknown serials: the scan log is Phase 4's evidence.
    // A registered pack whose code looks copied is reported, after the scan is saved.
    const anomaly = results.find((r) => r.agent === 'anomaly');
    const copied = onCopied && record.unit && anomaly?.verdict === 'CLONE_SUSPECTED';
    const save = async () => {
      await saveScan(db, { verdict, code, hash, location, device_id, scannedAt });
      if (copied) {
        const reason = anomaly.evidence.find((e) => e.detail)?.detail ?? 'its code was found copied';
        await onCopied({ hash, unit: record.unit, batchId: record.unit.batch_id, reason });
      }
    };
    return { verdict, save };
  };
}

// Find the pack's registry record: its unit, batch and drug (any may be
// missing), and for a registered pack its journey and where it was delivered.
async function lookUp(ledger, code, hash) {
  if (code.scheme === 'GTIN_ONLY') {
    return { unit: null, batch: null, drug: await ledger.getDrug(code.gtin), trail: [], custody: null };
  }
  const unit = hash ? await ledger.getUnit(hash) : null;
  const batchId = hash ? unit?.batch_id : code.batch; // a serial's batch comes from the registry, not the print
  const batch = batchId ? await ledger.getBatch(batchId) : null;
  const gtin = batch?.gtin ?? code.gtin;
  const drug = gtin ? await ledger.getDrug(gtin) : null;
  const trail = unit && batch ? await ledger.getTrail(unit, batch) : [];
  const custody = unit ? await ledger.getCustody(unit, trail) : null;
  return { unit, batch, drug, trail, custody };
}

// Run one check. If it crashes, report ERROR instead of crashing the scan.
async function runCheck(agent, check) {
  const started = Date.now();
  try {
    const result = await check();
    return AgentResult.parse({ agent, ...result, elapsed_ms: Date.now() - started });
  } catch (err) {
    console.error(`${agent} check failed:`, err);
    const evidence = [{ signal: 'agent_error', detail: 'This check could not run' }];
    return AgentResult.parse({ agent, verdict: 'ERROR', evidence, elapsed_ms: Date.now() - started });
  }
}

async function saveScan(db, { verdict, code, hash, location, device_id, scannedAt }) {
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO scans (scan_id, serial_hash, gtin, batch_id, lat, lon, scanned_at, device_id, code_format, scheme)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [verdict.scan_id, hash, code.gtin, verdict.batch.id ?? code.batch, location?.lat ?? null, location?.lon ?? null,
        scannedAt, device_id, code.symbology, code.scheme],
    );
    await tx.query(
      'INSERT INTO verdicts (scan_id, level, confidence, unit_level, narrative) VALUES ($1, $2, $3, $4, $5)',
      [verdict.scan_id, verdict.verdict, verdict.confidence, verdict.unit_level, verdict.narrative],
    );
    for (const a of verdict.agents) {
      await tx.query(
        `INSERT INTO agent_results (scan_id, agent_name, verdict, score, hard_fail, evidence, elapsed_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [verdict.scan_id, a.agent, a.verdict, a.score, a.hard_fail, JSON.stringify(a.evidence), a.elapsed_ms],
      );
    }
  });
}
