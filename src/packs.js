// Pack codes: new serials to print, and scanned codes turned into serial hashes.
//
//   const label = packLabel(batch, newSerial());   // { serial, gs1, data }
//   const hashes = hashesOf(req.body.codes, salt); // for Ship / Receive
//
// Serials are random, so nobody can guess the next valid one. Only the hash
// (SHA-256 of serial + SERIAL_SALT) goes to the ledger.

import { randomInt } from 'node:crypto';

import { GS } from './parsers/gs1.js';
import { ParseError, parseCode, serialHash } from './parsers/index.js';

// No 0/O or 1/I/L, so a serial can be read off a pack by eye
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const SERIAL_LENGTH = 12; // about 59 bits

export function newSerial() {
  let serial = '';
  for (let i = 0; i < SERIAL_LENGTH; i++) serial += ALPHABET[randomInt(ALPHABET.length)];
  return serial;
}

// YYYY-MM-DD -> YYMMDD
const yymmdd = (date) => date.slice(2).replaceAll('-', '');

// GS1 code for one pack. `gs1` is printed under the code for people,
// `data` goes inside the DataMatrix (GS ends the batch, which has no fixed length).
export function packLabel({ gtin, expiryDate, batchId }, serial) {
  return {
    serial,
    gs1: `(01)${gtin}(17)${yymmdd(expiryDate)}(10)${batchId}(21)${serial}`,
    data: `01${gtin}17${yymmdd(expiryDate)}10${batchId}${GS}21${serial}`,
  };
}

export const hashOfSerial = (serial, salt) => serialHash({ serial }, salt);

// Scanned codes -> serial hashes, same order. A bad code is named by its position.
export function hashesOf(codes, salt) {
  return codes.map((payload, i) => {
    let code;
    try {
      code = parseCode(payload);
    } catch (err) {
      if (err instanceof ParseError) throw new ParseError(`code ${i + 1}: ${err.message}`);
      throw err;
    }
    const hash = serialHash(code, salt);
    if (!hash) throw new ParseError(`code ${i + 1}: has no serial number, so it can't identify one pack`);
    return hash;
  });
}

// "unit <hash> is not yours" -> "code 2 is not yours"
export async function namingCodes(hashes, call) {
  try {
    return await call();
  } catch (err) {
    hashes.forEach((hash, i) => {
      err.message = err.message.replace(`unit ${hash}`, `code ${i + 1}`);
    });
    throw err;
  }
}