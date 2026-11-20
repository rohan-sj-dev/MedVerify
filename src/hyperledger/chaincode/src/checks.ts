export const MAX_UNITS_PER_TX = 500;

const GTIN = /^\d{14}$/;
const BATCH_ID = /^[A-Za-z0-9./-]{1,20}$/;
const SERIAL_HASH = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const BUSINESS = /^[a-z0-9-]{3,40}$/;
const ACTOR_ID = /^[A-Za-z0-9]{1,30}MSP:[a-z0-9-]{3,40}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

// GS1 check digit: weights 3 and 1 in alternating way
function gtinCheckDigitOk(gtin: string): boolean {
  let sum = 0;
  for (let i = 0; i < 13; i++) {
    const digit = Number(gtin[i]);
    sum += i % 2 === 0 ? digit * 3 : digit;
  }
  return (10 - (sum % 10)) % 10 === Number(gtin[13]);
}

export function checkGtin(value: string): string {
  check(GTIN.test(value) && gtinCheckDigitOk(value), `bad GTIN ${value}`);
  return value;
}

export function checkBatchId(value: string): string {
  check(BATCH_ID.test(value), `bad batch id ${value}`);
  return value;
}

export function checkSerialHash(value: string): string {
  check(SERIAL_HASH.test(value), 'bad serial hash');
  return value;
}

export function checkActorId(value: string): string {
  check(ACTOR_ID.test(value), `bad participant id ${value}`);
  return value;
}

export function checkDate(value: string, name: string): string {
  check(DATE.test(value), `${name} must be YYYY-MM-DD`);
  const parsed = new Date(`${value}T00:00:00Z`);
  check(!isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value, `${name} ${value} is not a real date`);
  return value;
}

export function checkText(value: string, name: string, maxLength: number): string {
  const text = value.trim();
  check(text.length > 0 && text.length <= maxLength, `${name} must be 1-${maxLength} characters`);
  check(!CONTROL_CHARS.test(text), `${name} has control characters`);
  return text;
}

export function checkFlag(value: string, name: string): boolean {
  check(value === 'true' || value === 'false', `${name} must be true or false`);
  return value === 'true';
}

// A JSON array of serial hashes: '["ab12...", "cd34..."]'.
export function checkHashList(json: string): string[] {
  let list: unknown;
  try {
    list = JSON.parse(json);
  } catch {
    throw new Error('serial hashes must be a JSON array');
  }
  check(Array.isArray(list), 'serial hashes must be a JSON array');
  check(list.length >= 1 && list.length <= MAX_UNITS_PER_TX, `send 1-${MAX_UNITS_PER_TX} serial hashes at a time`);

  const hashes: string[] = [];
  for (const item of list) {
    check(typeof item === 'string', 'bad serial hash');
    hashes.push(checkSerialHash(item));
  }
  check(new Set(hashes).size === hashes.length, 'the same serial hash is listed twice');
  return hashes;
}