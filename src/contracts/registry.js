/**
 * Request shapes for the manufacturer and pharmacy routes.
 *
 * The chaincode checks every rule again (GTIN check digit, real dates, owners);
 * these only catch mistakes early, with clearer messages.
 */

import { z } from 'zod';

export const MAX_UNITS = 500; // one ledger transaction

const Gtin = z.string().regex(/^\d{14}$/, '14 digits');
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const BusinessId = z.string().regex(/^[a-z0-9-]{3,40}$/, 'a business id such as pharm-pune-07');

/** Scanned pack codes, exactly as the scanner returned them. */
const Codes = z.array(z.string().min(1).max(200)).min(1).max(MAX_UNITS);

export const NewDrug = z.object({
  gtin: Gtin,
  brand_name: z.string().trim().min(1).max(80),
  salt: z.string().trim().min(1).max(120).describe('Active ingredient, e.g. Paracetamol.'),
  strength: z.string().trim().min(1).max(40),
  dosage_form: z.string().trim().min(1).max(40),
  nti: z.boolean().default(false),
});

export const NewBatch = z.object({
  batch_id: z.string().regex(/^[A-Za-z0-9./-]{1,20}$/, 'letters, digits . / - (1 to 20)'),
  gtin: Gtin,
  mfg_date: IsoDate,
  expiry_date: IsoDate,
});

export const NewUnits = z.object({
  count: z.number().int().min(1).max(MAX_UNITS),
});

export const Shipment = z.object({
  to: BusinessId,
  codes: Codes,
});

export const Recall = z.object({
  reason: z.string().trim().min(1).max(200),
});

export const CodeList = z.object({
  codes: Codes,
});

export const OneCode = z.object({
  code: z.string().min(1).max(200),
});