// Runs the compiled contract (dist/) against the fake context.
//   npm test

const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

const { MedTraceContract } = require('../dist/medtrace.contract');
const { as, reset } = require('./mock');

const contract = new MedTraceContract();

const MFR = as('Org1MSP', 'mfr-demo-01', 'manufacturer');
const MFR2 = as('Org1MSP', 'mfr-other', 'manufacturer');
const PHARM = as('Org2MSP', 'pharm-pune-07', 'pharmacy');
const PHARM2 = as('Org2MSP', 'pharm-other', 'pharmacy');
const REGULATOR = as('Org3MSP', 'regulator-demo', 'regulator');
const SYSTEM = as('Org3MSP', 'anomaly-agent', 'system');

const GTIN = '08901234567890';
const PHARM_ID = 'Org2MSP:pharm-pune-07';
const hash = (n) => n.toString(16).padStart(64, '0');
const list = (...ns) => JSON.stringify(ns.map(hash));
const unit = async (n) => JSON.parse(await contract.GetUnit(REGULATOR, hash(n)));

// A drug, one batch and three units owned by the manufacturer.
async function seed() {
  await contract.RegisterDrug(MFR, GTIN, 'Dolo 650', 'Paracetamol', '650 mg', 'tablet', 'false');
  await contract.CreateBatch(MFR, 'B4471', GTIN, '2026-04-30', '2027-12-31');
  await contract.CommissionUnits(MFR, 'B4471', list(1, 2, 3));
}

// Units 1 and 2 shipped to and received by the pharmacy.
async function toPharmacy() {
  await contract.Ship(MFR, list(1, 2), PHARM_ID);
  await contract.Receive(PHARM, list(1, 2));
}

beforeEach(async () => {
  reset();
  await seed();
});

// ---- happy path

test('manufacturer -> pharmacy -> customer', async () => {
  await toPharmacy();
  await contract.Dispense(PHARM, hash(1));

  const history = JSON.parse(await contract.GetUnitHistory(REGULATOR, hash(1)));
  const trail = history.map((v) => `${v.unit.status}@${v.unit.owner}`);
  assert.deepEqual(trail, [
    'COMMISSIONED@Org1MSP:mfr-demo-01',
    'IN_TRANSIT@Org1MSP:mfr-demo-01',
    'AT_PHARMACY@Org2MSP:pharm-pune-07',
    'DISPENSED@Org2MSP:pharm-pune-07',
  ]);
});

test('shipping again before receipt redirects the pack', async () => {
  await contract.Ship(MFR, list(1), 'Org2MSP:pharm-other');
  await contract.Ship(MFR, list(1), PHARM_ID);
  await assert.rejects(contract.Receive(PHARM2, list(1)), /not shipped to you/);
  await contract.Receive(PHARM, list(1));
});

// ---- identity

test('an org cannot issue a role outside its MSP', async () => {
  const fakeRegulator = as('Org2MSP', 'evil', 'regulator');
  await assert.rejects(contract.RecallBatch(fakeRegulator, 'B4471', 'x'), /Org2MSP may not issue the role regulator/);
});

test('an unknown MSP is rejected', async () => {
  const stranger = as('Org9MSP', 'x-corp', 'manufacturer');
  await assert.rejects(contract.CreateBatch(stranger, 'B1', GTIN, '2026-01-01', '2027-01-01'), /not part of MedVerify/);
});

test('MSP named like an Object property is rejected', async () => {
  const sneaky = as('constructor', 'x-corp', 'manufacturer');
  await assert.rejects(contract.CreateBatch(sneaky, 'B1', GTIN, '2026-01-01', '2027-01-01'), /not part of MedVerify/);
});

test('a pharmacy cannot register a drug', async () => {
  await assert.rejects(contract.RegisterDrug(PHARM, '08901234567906', 'X', 'Y', '1', 't', 'false'), /pharmacy may not/);
});

// ---- ownership

test("a manufacturer cannot make batches of another's drug", async () => {
  await assert.rejects(contract.CreateBatch(MFR2, 'B9', GTIN, '2026-01-01', '2027-01-01'), /belongs to another manufacturer/);
});

test('only the owner can ship a unit', async () => {
  await assert.rejects(contract.Ship(MFR2, list(1), PHARM_ID), /is not yours/);
});

test('a pharmacy cannot take stock not shipped to it', async () => {
  await assert.rejects(contract.Receive(PHARM, list(3)), /not shipped to you/);
});

test('receiving a pack twice says it was already received', async () => {
  await toPharmacy();
  await assert.rejects(contract.Receive(PHARM, list(1)), /you already received unit/);
  await assert.rejects(contract.Receive(PHARM2, list(1)), /not shipped to you/);
  await contract.Dispense(PHARM, hash(1));
  await assert.rejects(contract.Receive(PHARM, list(1)), /you already received unit/);
});

test('a distributor rescanning a pack it shipped on is told so', async () => {
  const DIST = as('Org1MSP', 'dist-mumbai', 'distributor');
  await contract.Ship(MFR, list(3), 'Org1MSP:dist-mumbai');
  await contract.Receive(DIST, list(3));
  await assert.rejects(contract.Receive(DIST, list(3)), /you already received unit/);
  await contract.Ship(DIST, list(3), PHARM_ID);
  await assert.rejects(contract.Receive(DIST, list(3)), /shipped it on to pharm-pune-07/);
  await contract.Receive(PHARM, list(3));
});

test('a pack cannot be sold twice, or before it is received', async () => {
  await contract.Ship(MFR, list(3), PHARM_ID);
  await assert.rejects(contract.Dispense(PHARM, hash(3)), /receive it first/);
  await toPharmacy();
  await contract.Dispense(PHARM, hash(1));
  await assert.rejects(contract.Dispense(PHARM, hash(1)), /already sold/);
});

test('a suspended pack cannot be sold until a regulator lifts it', async () => {
  await toPharmacy();
  await contract.Suspend(SYSTEM, hash(1), 'seen in two cities');
  await assert.rejects(contract.Dispense(PHARM, hash(1)), /suspended/);
  await contract.LiftSuspension(REGULATOR, hash(1));
  await contract.Dispense(PHARM, hash(1));
});

test("a pharmacy cannot dispense another pharmacy's unit", async () => {
  await toPharmacy();
  await assert.rejects(contract.Dispense(PHARM2, hash(1)), /is not yours/);
});

// ---- inputs

test('bad inputs are rejected', async () => {
  await assert.rejects(contract.RegisterDrug(MFR, '08901234567891', 'X', 'Y', '1', 't', 'false'), /bad GTIN/);
  await assert.rejects(contract.CreateBatch(MFR, 'B9', GTIN, '2026-02-30', '2027-01-01'), /not a real date/);
  await assert.rejects(contract.CreateBatch(MFR, 'B\u0000x', GTIN, '2026-01-01', '2027-01-01'), /bad batch id/);
  await assert.rejects(contract.CreateBatch(MFR, 'B9', GTIN, '2027-01-01', '2026-01-01'), /after mfgDate/);
  await assert.rejects(contract.CreateBatch(MFR, 'B9', GTIN, '2027-01-01', '2028-01-01'), /in the future/);
  await assert.rejects(contract.CommissionUnits(MFR, 'B4471', list(4, 4)), /listed twice/);
  await assert.rejects(contract.CommissionUnits(MFR, 'B4471', '["SERIAL123"]'), /bad serial hash/);
});

// ---- recall, expiry, suspension

test('a recall shows on every unit and blocks dispensing', async () => {
  await toPharmacy();
  await assert.rejects(contract.RecallBatch(PHARM, 'B4471', 'x'), /may not recall/);
  await contract.RecallBatch(MFR, 'B4471', 'sterility failure');

  assert.equal((await unit(1)).status, 'RECALLED');
  assert.equal((await unit(3)).status, 'RECALLED');
  await assert.rejects(contract.Dispense(PHARM, hash(2)), /is recalled/);
});

test("a manufacturer recalls only its own batches; the regulator recalls any", async () => {
  await assert.rejects(contract.RecallBatch(MFR2, 'B4471', 'x'), /may not recall B4471/);
  await contract.RecallBatch(REGULATOR, 'B4471', 'failed assay');
  assert.equal((await unit(1)).status, 'RECALLED');
  await assert.rejects(contract.RecallBatch(MFR, 'B4471', 'x'), /already recalled/);
});

test('only the regulator lifts a recall, and the packs read as before', async () => {
  await toPharmacy();
  await contract.RecallBatch(MFR, 'B4471', 'sterility failure');
  await assert.rejects(contract.LiftRecall(MFR, 'B4471', 'retested'), /manufacturer may not/);
  await assert.rejects(contract.LiftRecall(PHARM, 'B4471', 'retested'), /pharmacy may not/);

  await contract.LiftRecall(REGULATOR, 'B4471', 'retest passed');
  assert.equal((await unit(1)).status, 'AT_PHARMACY');
  assert.equal((await unit(3)).status, 'COMMISSIONED');
  assert.equal(JSON.parse(await contract.GetBatch(REGULATOR, 'B4471')).status, 'ACTIVE');
  await contract.Dispense(PHARM, hash(1)); // on sale again
  await assert.rejects(contract.LiftRecall(REGULATOR, 'B4471', 'x'), /is not recalled/);
});

test('an expired pack cannot be dispensed', async () => {
  await contract.CreateBatch(MFR, 'B3302', GTIN, '2025-01-31', '2026-06-30');
  await contract.CommissionUnits(MFR, 'B3302', list(20));
  await contract.Ship(MFR, list(20), PHARM_ID);
  await contract.Receive(PHARM, list(20));
  await assert.rejects(contract.Dispense(PHARM, hash(20)), /expired on 2026-06-30/);
});

test('only a regulator lifts a suspension, back to where it was', async () => {
  await toPharmacy();
  await contract.Dispense(PHARM, hash(1));
  await assert.rejects(contract.Suspend(MFR, hash(1), 'x'), /manufacturer may not/);
  await contract.Suspend(SYSTEM, hash(1), 'seen in two cities');
  await assert.rejects(contract.LiftSuspension(MFR, hash(1)), /manufacturer may not/);

  await contract.LiftSuspension(REGULATOR, hash(1));
  assert.equal((await unit(1)).status, 'DISPENSED');
});