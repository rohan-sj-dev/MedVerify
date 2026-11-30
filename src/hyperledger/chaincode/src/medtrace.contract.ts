// MedTrace contract: the registry rules on-chain.

import { Context, Contract, Info, Returns, Transaction } from 'fabric-contract-api';

import {BUSINESS, check, checkActorId, checkBatchId, checkDate, 
  checkFlag, checkGtin, checkHashList, checkSerialHash, checkText,} from './checks';
  
import { canMove, effectiveStatus } from './lifecycle';
import { RECEIVERS, ROLES_OF_MSP } from './orgs';
import type { Actor, Batch, Drug, Role, Unit, UnitStatus } from './types';

@Info({ title: 'MedTrace', description: 'MedVerify medicine registry' })
export class MedTraceContract extends Contract {
  constructor() {
    super('MedTrace');
  }

  @Transaction()
  async RegisterDrug(ctx: Context, gtin: string, brandName: string, salt: string, strength: string, dosageForm: string, nti: string): Promise<void> {
    const actor = this.requireRole(ctx, ['manufacturer']);
    const drug: Drug = {
      gtin: checkGtin(gtin),
      brandName: checkText(brandName, 'brandName', 80),
      salt: checkText(salt, 'salt', 120),
      strength: checkText(strength, 'strength', 40),
      dosageForm: checkText(dosageForm, 'dosageForm', 40),
      nti: checkFlag(nti, 'nti'),
      owner: actor.id,
    };
    check(!(await this.get(ctx, 'drug', gtin)), `drug ${gtin} already exists`);

    await this.put(ctx, 'drug', gtin, drug);
    this.emit(ctx, 'DrugRegistered', { gtin });
  }

  @Transaction()
  async CreateBatch(ctx: Context, batchId: string, gtin: string, mfgDate: string, expiryDate: string): Promise<void> {
    const actor = this.requireRole(ctx, ['manufacturer']);
    checkBatchId(batchId);
    checkGtin(gtin);
    checkDate(mfgDate, 'mfgDate');
    checkDate(expiryDate, 'expiryDate');
    check(expiryDate > mfgDate, 'expiryDate must be after mfgDate');
    check(mfgDate <= this.today(ctx), 'mfgDate is in the future');

    // fix: Only the drug's own manufacturer can make batches of it
    const drug = await this.mustGet<Drug>(ctx, 'drug', gtin);
    check(drug.owner === actor.id, `drug ${gtin} belongs to another manufacturer`);
    check(!(await this.get(ctx, 'batch', batchId)), `batch ${batchId} already exists`);

    const batch: Batch = {
      batchId,
      gtin,
      mfgDate,
      expiryDate,
      manufacturerId: actor.id,
      status: 'ACTIVE',
      recallReason: null,
    };
    await this.put(ctx, 'batch', batchId, batch);
    this.emit(ctx, 'BatchCreated', { batchId, gtin });
  }

  // serialHashes: JSON array of up to 500 hashes(limits)
  @Transaction()
  async CommissionUnits(ctx: Context, batchId: string, serialHashes: string): Promise<void> {
    const actor = this.requireRole(ctx, ['manufacturer']);
    const hashes = checkHashList(serialHashes);
    const batch = await this.mustGet<Batch>(ctx, 'batch', checkBatchId(batchId));
    check(batch.manufacturerId === actor.id, 'only the batch manufacturer may add units');
    check(batch.status === 'ACTIVE', `batch ${batchId} is recalled`);

    const now = this.now(ctx);
    for (const serialHash of hashes) {
      check(!(await this.get(ctx, 'unit', serialHash)), `unit ${serialHash} already exists`);
      const unit: Unit = {
        serialHash,
        batchId,
        status: 'COMMISSIONED',
        owner: actor.id,
        pendingTo: null,
        suspendedFrom: null,
        updatedAt: now,
      };
      await this.put(ctx, 'unit', serialHash, unit);
    }
    this.emit(ctx, 'UnitsCommissioned', { batchId, serialHashes: hashes });
  }

  // Send packs to a receiver ("<msp>:<business>")
  @Transaction()
  async Ship(ctx: Context, serialHashes: string, to: string): Promise<void> {
    const actor = this.requireRole(ctx, ['manufacturer', 'distributor']);
    const hashes = checkHashList(serialHashes);
    checkActorId(to);
    check(to !== actor.id, 'cannot ship to yourself');
    const receiverMsp = to.split(':')[0];
    check(Object.hasOwn(ROLES_OF_MSP, receiverMsp), `${receiverMsp} is not part of MedVerify`);
    check(ROLES_OF_MSP[receiverMsp].some((role) => RECEIVERS.includes(role)), `${receiverMsp} cannot receive stock`);

    const batches = new Map<string, Batch>();
    const now = this.now(ctx);
    for (const serialHash of hashes) {
      const unit = await this.ownedUnit(ctx, serialHash, actor);
      const batch = await this.batchOf(ctx, unit, batches);
      check(batch.status === 'ACTIVE', `batch ${batch.batchId} is recalled`);
      check(canMove(unit.status, 'IN_TRANSIT'), `a ${unit.status} pack cannot be shipped`);

      unit.status = 'IN_TRANSIT';
      unit.pendingTo = to;
      unit.updatedAt = now;
      await this.put(ctx, 'unit', serialHash, unit);
    }
    this.emit(ctx, 'Shipped', { from: actor.id, to, serialHashes: hashes });
  }

  // Accept packs shipped, change of ownership
  @Transaction()
  async Receive(ctx: Context, serialHashes: string): Promise<void> {
    const actor = this.requireRole(ctx, ['distributor', 'pharmacy']);
    const hashes = checkHashList(serialHashes);
    const next: UnitStatus = actor.role === 'pharmacy' ? 'AT_PHARMACY' : 'IN_TRANSIT';

    const batches = new Map<string, Batch>();
    const now = this.now(ctx);
    const senders = new Set<string>();
    for (const serialHash of hashes) {
      const unit = await this.mustGet<Unit>(ctx, 'unit', serialHash);
      this.checkShippedTo(unit, actor);
      const batch = await this.batchOf(ctx, unit, batches);
      check(batch.status === 'ACTIVE', `batch ${batch.batchId} is recalled: do not accept it`);
      check(canMove(unit.status, next), `${unit.status} -> ${next} is not allowed`);

      senders.add(unit.owner);
      unit.owner = actor.id;
      unit.pendingTo = null;
      unit.status = next;
      unit.updatedAt = now;
      await this.put(ctx, 'unit', serialHash, unit);
    }
    this.emit(ctx, 'Received', { by: actor.id, from: [...senders], serialHashes: hashes });
  }

  @Transaction()
  async Dispense(ctx: Context, serialHash: string): Promise<void> {
    const actor = this.requireRole(ctx, ['pharmacy']);
    const unit = await this.mustGet<Unit>(ctx, 'unit', checkSerialHash(serialHash));
    check(unit.pendingTo !== actor.id, `unit ${serialHash} was shipped to you but not received yet: receive it first`);
    check(unit.owner === actor.id, `unit ${serialHash} is not yours`);
    check(unit.status !== 'DISPENSED', `unit ${serialHash} was already sold`);
    check(unit.status !== 'SUSPENDED', `unit ${serialHash} is suspended as a possible copy until a regulator reviews it`);
    
    const batch = await this.mustGet<Batch>(ctx, 'batch', unit.batchId);
    check(batch.status === 'ACTIVE', `batch ${batch.batchId} is recalled`);
    check(batch.expiryDate >= this.today(ctx), `batch ${batch.batchId} expired on ${batch.expiryDate}`);
    check(canMove(unit.status, 'DISPENSED'), `a ${unit.status} pack cannot be dispensed`);

    unit.status = 'DISPENSED';
    unit.updatedAt = this.now(ctx);
    await this.put(ctx, 'unit', serialHash, unit);
    this.emit(ctx, 'Dispensed', { by: actor.id, serialHash });
  }

  // Called by the anomaly agent when a serial looks copied(or sus)
  @Transaction()
  async Suspend(ctx: Context, serialHash: string, reason: string): Promise<void> {
    this.requireRole(ctx, ['system']);
    const unit = await this.mustGet<Unit>(ctx, 'unit', checkSerialHash(serialHash));
    const why = checkText(reason, 'reason', 200);
    check(canMove(unit.status, 'SUSPENDED'), `a ${unit.status} pack cannot be suspended`);

    unit.suspendedFrom = unit.status;
    unit.status = 'SUSPENDED';
    unit.updatedAt = this.now(ctx);
    await this.put(ctx, 'unit', serialHash, unit);
    this.emit(ctx, 'Suspended', { serialHash, reason: why });
  }

  // Only a regulator can lift a suspension
  @Transaction()
  async LiftSuspension(ctx: Context, serialHash: string): Promise<void> {
    this.requireRole(ctx, ['regulator']);
    const unit = await this.mustGet<Unit>(ctx, 'unit', checkSerialHash(serialHash));
    check(unit.status === 'SUSPENDED' && unit.suspendedFrom !== null, 'unit is not suspended');

    unit.status = unit.suspendedFrom;
    unit.suspendedFrom = null;
    unit.updatedAt = this.now(ctx);
    await this.put(ctx, 'unit', serialHash, unit);
    this.emit(ctx, 'SuspensionLifted', { serialHash });
  }

  // One write: units read as RECALLED through their batch
  @Transaction()
  async RecallBatch(ctx: Context, batchId: string, reason: string): Promise<void> {
    const actor = this.actor(ctx);
    const batch = await this.mustGet<Batch>(ctx, 'batch', checkBatchId(batchId));
    const why = checkText(reason, 'reason', 200);
    const ownMaker = actor.role === 'manufacturer' && actor.id === batch.manufacturerId;
    check(actor.role === 'regulator' || ownMaker, `a ${actor.role} may not recall ${batchId}`);
    check(batch.status === 'ACTIVE', `batch ${batchId} is already recalled`);

    batch.status = 'RECALLED';
    batch.recallReason = why;
    await this.put(ctx, 'batch', batchId, batch);
    this.emit(ctx, 'BatchRecalled', { batchId, by: actor.id, reason: why });
  }

  // Only the regulator lifts a recall, whoever made it: a manufacturer cannot
  // put back on sale a batch the regulator stopped. The packs were never
  // changed by the recall, so each reads as it was before.
  @Transaction()
  async LiftRecall(ctx: Context, batchId: string, reason: string): Promise<void> {
    const actor = this.requireRole(ctx, ['regulator']);
    const batch = await this.mustGet<Batch>(ctx, 'batch', checkBatchId(batchId));
    const why = checkText(reason, 'reason', 200);
    check(batch.status === 'RECALLED', `batch ${batchId} is not recalled`);

    batch.status = 'ACTIVE';
    batch.recallReason = null;
    await this.put(ctx, 'batch', batchId, batch);
    this.emit(ctx, 'RecallLifted', { batchId, by: actor.id, reason: why });
  }

  @Transaction(false)
  @Returns('string')
  async GetDrug(ctx: Context, gtin: string): Promise<string> {
    return JSON.stringify(await this.mustGet<Drug>(ctx, 'drug', checkGtin(gtin)));
  }

  @Transaction(false)
  @Returns('string')
  async GetBatch(ctx: Context, batchId: string): Promise<string> {
    return JSON.stringify(await this.mustGet<Batch>(ctx, 'batch', checkBatchId(batchId)));
  }

  // Unit as a scan can see
  @Transaction(false)
  @Returns('string')
  async GetUnit(ctx: Context, serialHash: string): Promise<string> {
    const unit = await this.mustGet<Unit>(ctx, 'unit', checkSerialHash(serialHash));
    const batch = await this.mustGet<Batch>(ctx, 'batch', unit.batchId);
    unit.status = effectiveStatus(unit, batch);
    return JSON.stringify(unit);
  }

  //History: Every version of the unit from the chain, oldest first
  @Transaction(false)
  @Returns('string')
  async GetUnitHistory(ctx: Context, serialHash: string): Promise<string> {
    const key = ctx.stub.createCompositeKey('unit', [checkSerialHash(serialHash)]);
    const versions: { txId: string; unit: Unit }[] = [];
    for await (const change of ctx.stub.getHistoryForKey(key)) {
      if (change.isDelete) continue;
      versions.push({ txId: change.txId, unit: JSON.parse(Buffer.from(change.value).toString()) as Unit });
    }
    check(versions.length > 0, 'no such unit');
    versions.reverse();
    return JSON.stringify(versions);
  }

  //helpers

  // Caller identity: MSP ID decides which roles the attributes may claim
  private actor(ctx: Context): Actor {
    const msp = ctx.clientIdentity.getMSPID();
    const business = ctx.clientIdentity.getAttributeValue('medverify.business');
    const role = ctx.clientIdentity.getAttributeValue('medverify.role');

    check(Object.hasOwn(ROLES_OF_MSP, msp), `organisation ${msp} is not part of MedVerify`);
    check(business !== null && BUSINESS.test(business), 'certificate has no valid medverify.business');
    check(role !== null && ROLES_OF_MSP[msp].includes(role as Role), `${msp} may not issue the role ${role}`);
    return { id: `${msp}:${business}`, msp, business, role: role as Role };
  }

  private requireRole(ctx: Context, roles: Role[]): Actor {
    const actor = this.actor(ctx);
    check(roles.includes(actor.role), `a ${actor.role} may not do this`);
    return actor;
  }

  private checkShippedTo(unit: Unit, actor: Actor): void {
    if (unit.pendingTo === actor.id) return;
    const id = `unit ${unit.serialHash}`;
    if (unit.owner === actor.id) {
      const onward = unit.pendingTo ? ` and have shipped it on to ${unit.pendingTo.split(':')[1]}` : '';
      throw new Error(`you already received ${id}${onward}`);
    }
    throw new Error(`${id} was not shipped to you`);
}

  private async ownedUnit(ctx: Context, serialHash: string, actor: Actor): Promise<Unit> {
    const unit = await this.mustGet<Unit>(ctx, 'unit', serialHash);
    check(unit.owner === actor.id, `unit ${serialHash} is not yours`);
    return unit;
  }

  // Reads each batch once per transaction
  private async batchOf(ctx: Context, unit: Unit, cache: Map<string, Batch>): Promise<Batch> {
    let batch = cache.get(unit.batchId);
    if (!batch) {
      batch = await this.mustGet<Batch>(ctx, 'batch', unit.batchId);
      cache.set(unit.batchId, batch);
    }
    return batch;
  }

  // Transaction time, (same on every peer)
  private now(ctx: Context): string {
    return ctx.stub.getDateTimestamp().toISOString();
  }

  private today(ctx: Context): string {
    return this.now(ctx).slice(0, 10);
  }

  // One event per transaction
  private emit(ctx: Context, name: string, payload: object): void {
    ctx.stub.setEvent(name, Buffer.from(JSON.stringify(payload)));
  }

  private async get<T>(ctx: Context, type: string, id: string): Promise<T | null> {
    const bytes = await ctx.stub.getState(ctx.stub.createCompositeKey(type, [id]));
    return bytes && bytes.length > 0 ? (JSON.parse(Buffer.from(bytes).toString()) as T) : null;
  }

  private async mustGet<T>(ctx: Context, type: string, id: string): Promise<T> {
    const value = await this.get<T>(ctx, type, id);
    check(value, `no ${type} ${id}`);
    return value;
  }

  private async put(ctx: Context, type: string, id: string, value: object): Promise<void> {
    await ctx.stub.putState(ctx.stub.createCompositeKey(type, [id]), Buffer.from(JSON.stringify(value)));
  }
}