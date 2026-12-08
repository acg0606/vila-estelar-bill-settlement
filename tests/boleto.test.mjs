import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBankLine, buildCollectionLine, dueDateFromFactor, factorForDate, formatLine, mod10,
  mod11Bank, parseBoleto,
} from '../agent/boleto.mjs';
import { SAMPLE_BILLS } from '../agent/samples.mjs';

test('due-date factor honours the 2025-02-22 reset to 1000', () => {
  assert.equal(dueDateFromFactor(1000, '2000-08-01'), '2000-07-03');
  assert.equal(dueDateFromFactor(9999, '2025-02-01'), '2025-02-21');
  assert.equal(dueDateFromFactor(1000, '2025-03-01'), '2025-02-22');
  assert.equal(dueDateFromFactor(1001, '2025-03-01'), '2025-02-23');
  assert.equal(dueDateFromFactor(1661, '2026-12-07'), '2026-12-15');
  assert.equal(dueDateFromFactor(0), null);
  assert.equal(factorForDate('2025-02-22'), 1000);
  assert.equal(factorForDate('2025-02-21'), 9999);
});

test('check-digit primitives match FEBRABAN examples', () => {
  assert.equal(mod10('001905009'), 5);
  assert.equal(mod11Bank('0019373700000001000500940144816060680935031'), 3);
});

test('a bank boleto line decodes amount, due date and bank', () => {
  const line = buildBankLine({ bank: '341', dueDate: '2026-12-15', amountCents: 18_740, freeField: '1090000012345671234567890' });
  assert.equal(line, '34191090080001234567412345678903116610000018740');
  const r = parseBoleto(formatLine(line), { reference: '2026-12-07' });
  assert.equal(r.valid, true, r.errors.join(' '));
  assert.equal(r.kind, 'bank');
  assert.equal(r.bankCode, '341');
  assert.equal(r.amountCents, 18_740);
  assert.equal(r.dueDate, '2026-12-15');
  assert.equal(r.barcode.length, 44);
  // The 44-digit barcode parses to the same line.
  assert.equal(parseBoleto(r.barcode, { reference: '2026-12-07' }).line, line);
});

test('every altered digit of a bank line is rejected', () => {
  const line = buildBankLine({ bank: '001', dueDate: '2026-12-20', amountCents: 95_000, freeField: '9876543210987654321098765' });
  for (let i = 0; i < line.length; i++) {
    const altered = line.slice(0, i) + ((Number(line[i]) + 1) % 10) + line.slice(i + 1);
    assert.equal(parseBoleto(altered).valid, false, `digit ${i + 1} change went undetected`);
  }
});

test('collection slips use modulo 10 or 11 from the value identifier', () => {
  for (const valueId of ['6', '7', '8', '9']) {
    const line = buildCollectionLine({ segment: 2, valueId, amountCents: 8_932, issuerId: '0219', freeField: '2026121900420042004200420' });
    const r = parseBoleto(line);
    assert.equal(r.valid, true, r.errors.join(' '));
    assert.equal(r.kind, 'collection');
    assert.equal(r.segment, 2);
    assert.equal(r.checkModule, valueId === '6' || valueId === '7' ? 'mod10' : 'mod11');
    assert.equal(r.amountCents, 8_932);
    assert.equal(r.amountIsReference, valueId === '7' || valueId === '9');
    assert.equal(r.dueDateCandidate, '2026-12-19');
    const altered = line.slice(0, 20) + ((Number(line[20]) + 3) % 10) + line.slice(21);
    assert.equal(parseBoleto(altered).valid, false);
  }
});

test('malformed input is rejected with a reason', () => {
  for (const input of ['', '123', 'abc', '3419109008000123456741234567890311661000001874']) {
    const r = parseBoleto(input);
    assert.equal(r.valid, false);
    assert.ok(r.errors.length > 0);
  }
  // Currency digit other than 9 (real) is rejected even with recomputed check digits.
  const r = parseBoleto('34101090080001234567412345678903116610000018740');
  assert.equal(r.valid, false);
});

test('sample bills are valid and match their declared metadata', () => {
  for (const s of SAMPLE_BILLS) {
    const r = parseBoleto(s.line, { reference: '2026-12-07' });
    assert.equal(r.valid, true, s.label + ': ' + r.errors.join(' '));
    assert.equal(r.amountCents, s.brlCents, s.label);
    assert.equal(r.dueDate || r.dueDateCandidate, s.dueDate, s.label);
  }
});
