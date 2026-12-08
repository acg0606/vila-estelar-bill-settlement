// Brazilian boleto / utility-bill line parser and validator.
//
// Two FEBRABAN layouts are supported:
//   • Bank boleto ("ficha de compensação"): 47-digit digitable line, 44-digit barcode.
//     Three fields with modulo-10 check digits, a modulo-11 general check digit, a 4-digit
//     due-date factor and a 10-digit amount in centavos.
//   • Collection slip ("arrecadação": water, power, gas, phone, taxes): 48-digit line made of
//     four 11-digit blocks plus one check digit each. The third digit selects modulo 10 or 11
//     and whether the amount is effective (6, 8) or a reference value (7, 9).
//
// The due-date factor counts days from 1997-10-07. It reached 9999 on 2025-02-21 and restarted
// at 1000 on 2025-02-22 (FEBRABAN rule). A factor is therefore ambiguous by 9000 days; the
// candidate closest to the reference date is chosen, as FEBRABAN recommends.
//
// The beneficiary name/tax ID is NOT encoded in the line. It comes from a payment preview on the
// gateway (Stark Bank `PaymentPreview`) or the document itself.

const FACTOR_BASE = Date.UTC(1997, 9, 7); // 1997-10-07
const DAY = 86_400_000;
const CYCLE = 9000;

export const SEGMENTS = {
  1: 'municipal (prefeituras)',
  2: 'sanitation (saneamento)',
  3: 'electricity and gas (energia elétrica e gás)',
  4: 'telecommunications (telecomunicações)',
  5: 'government agencies (órgãos governamentais)',
  6: 'payment booklets and others (carnês e assemelhados)',
  7: 'traffic fines (multas de trânsito)',
  9: 'bank-specific (uso exclusivo do banco)',
};

const digitsOnly = (input) => String(input ?? '').replace(/[\s.\-]/g, '');

/** Modulo 10 with weights 2,1,2,1… from the right; products above 9 add their digits. */
export function mod10(digits) {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    let p = Number(digits[i]) * weight;
    if (p > 9) p = Math.floor(p / 10) + (p % 10);
    sum += p;
    weight = weight === 2 ? 1 : 2;
  }
  return (10 - (sum % 10)) % 10;
}

function mod11Weights(digits) {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    sum += Number(digits[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  return sum % 11;
}

/** Bank boleto general check digit (barcode position 5): 0, 10 and 11 become 1. */
export function mod11Bank(digits) {
  const dv = 11 - mod11Weights(digits);
  return dv === 0 || dv === 10 || dv === 11 ? 1 : dv;
}

/** Collection-slip modulo 11: remainders 0 and 1 give 0; otherwise 11 − remainder. */
export function mod11Collection(digits) {
  const r = mod11Weights(digits);
  return r === 0 || r === 1 ? 0 : 11 - r;
}

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Resolve a due-date factor, honouring the 2025-02-22 reset to 1000. */
export function dueDateFromFactor(factor, reference = new Date()) {
  if (!Number.isInteger(factor) || factor < 0 || factor > 9999) throw Error('Invalid due-date factor.');
  if (factor === 0) return null; // "no due date"
  const ref = typeof reference === 'string' ? Date.parse(reference + 'T00:00:00Z') : reference.getTime();
  let best = null;
  for (let k = 0; k < 3; k++) {
    const ms = FACTOR_BASE + (factor + k * CYCLE) * DAY;
    if (best === null || Math.abs(ms - ref) < Math.abs(best - ref)) best = ms;
  }
  return iso(best);
}

/** Inverse of dueDateFromFactor for dates from 2000-07-03 onwards (used by fixtures/tests). */
export function factorForDate(isoDate) {
  const days = Math.round((Date.parse(isoDate + 'T00:00:00Z') - FACTOR_BASE) / DAY);
  if (days < 1000) throw Error('Dates before 2000-07-03 have no factor.');
  return ((days - 1000) % CYCLE) + 1000;
}

function bankLineToBarcode(l) {
  return l.slice(0, 4) + l[32] + l.slice(33, 47) + l.slice(4, 9) + l.slice(10, 20) + l.slice(21, 31);
}

function bankBarcodeToLine(b) {
  const f1 = b.slice(0, 4) + b.slice(19, 24);
  const f2 = b.slice(24, 34);
  const f3 = b.slice(34, 44);
  return f1 + mod10(f1) + f2 + mod10(f2) + f3 + mod10(f3) + b[4] + b.slice(5, 19);
}

function collectionModule(valueId) {
  if (valueId === '6' || valueId === '7') return { name: 'mod10', fn: mod10 };
  if (valueId === '8' || valueId === '9') return { name: 'mod11', fn: mod11Collection };
  return null;
}

function parseBank(line, barcode, reference) {
  const errors = [];
  const fields = [line.slice(0, 9), line.slice(10, 20), line.slice(21, 31)];
  const dvs = [line[9], line[20], line[31]].map(Number);
  fields.forEach((f, i) => {
    if (mod10(f) !== dvs[i]) errors.push(`Field ${i + 1} check digit should be ${mod10(f)}, found ${dvs[i]}.`);
  });
  const general = mod11Bank(barcode.slice(0, 4) + barcode.slice(5));
  if (general !== Number(barcode[4]))
    errors.push(`General check digit should be ${general}, found ${barcode[4]}.`);
  if (barcode[3] !== '9') errors.push('Currency code must be 9 (Brazilian real).');
  const factor = Number(barcode.slice(5, 9));
  const amountCents = Number(barcode.slice(9, 19));
  return {
    kind: 'bank',
    valid: errors.length === 0,
    errors,
    line,
    barcode,
    bankCode: barcode.slice(0, 3),
    currency: barcode[3],
    dueDateFactor: factor,
    dueDate: dueDateFromFactor(factor, reference),
    amountCents,
    amountIsReference: false,
    freeField: barcode.slice(19),
  };
}

function parseCollection(line, barcode) {
  const errors = [];
  if (barcode[0] !== '8') errors.push('Collection slips start with 8.');
  const valueId = barcode[2];
  const module = collectionModule(valueId);
  if (!module) {
    errors.push(`Value identifier ${valueId} is not 6, 7, 8 or 9.`);
  } else {
    if (line) {
      for (let i = 0; i < 4; i++) {
        const block = line.slice(i * 12, i * 12 + 11);
        const dv = Number(line[i * 12 + 11]);
        if (module.fn(block) !== dv)
          errors.push(`Block ${i + 1} check digit should be ${module.fn(block)}, found ${dv}.`);
      }
    }
    const general = module.fn(barcode.slice(0, 3) + barcode.slice(4));
    if (general !== Number(barcode[3]))
      errors.push(`General check digit should be ${general}, found ${barcode[3]}.`);
  }
  const segment = Number(barcode[1]);
  const free = barcode.slice(19);
  // Due dates are optional and issuer-specific; many issuers put YYYYMMDD at the start of the
  // free field. Report it only as a candidate.
  const ymd = free.slice(0, 8);
  const y = Number(ymd.slice(0, 4)), m = Number(ymd.slice(4, 6)), d = Number(ymd.slice(6, 8));
  const candidate = y >= 2000 && y <= 2099 && m >= 1 && m <= 12 && d >= 1 && d <= 31
    && iso(Date.UTC(y, m - 1, d)) === `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`
    ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : null;
  return {
    kind: 'collection',
    valid: errors.length === 0,
    errors,
    line: line || collectionBarcodeToLine(barcode),
    barcode,
    segment,
    segmentName: SEGMENTS[segment] || 'unknown',
    valueId,
    checkModule: module?.name || null,
    amountCents: Number(barcode.slice(4, 15)),
    amountIsReference: valueId === '7' || valueId === '9',
    issuerId: segment === 6 ? barcode.slice(15, 23) : barcode.slice(15, 19),
    dueDate: null,
    dueDateCandidate: candidate,
    freeField: free,
  };
}

export function collectionBarcodeToLine(b) {
  const module = collectionModule(b[2]);
  if (!module) throw Error('Unknown value identifier.');
  let out = '';
  for (let i = 0; i < 4; i++) {
    const block = b.slice(i * 11, i * 11 + 11);
    out += block + module.fn(block);
  }
  return out;
}

/**
 * Parse a digitable line (47 or 48 digits) or a barcode (44 digits).
 * Dots, spaces and dashes are ignored. Returns `{ valid, errors, kind, amountCents, dueDate, … }`.
 * `reference` (Date or YYYY-MM-DD) disambiguates the due-date factor; defaults to today.
 */
export function parseBoleto(input, { reference = new Date() } = {}) {
  const raw = digitsOnly(input);
  if (!/^\d+$/.test(raw)) return { valid: false, errors: ['Only digits, dots, spaces and dashes are allowed.'] };
  if (raw.length === 47) return parseBank(raw, bankLineToBarcode(raw), reference);
  if (raw.length === 48) {
    const barcode = [0, 1, 2, 3].map((i) => raw.slice(i * 12, i * 12 + 11)).join('');
    return parseCollection(raw, barcode);
  }
  if (raw.length === 44) {
    if (raw[0] === '8') return parseCollection(null, raw);
    return parseBank(bankBarcodeToLine(raw), raw, reference);
  }
  return { valid: false, errors: [`Expected 47 (bank) or 48 (collection) digits, or a 44-digit barcode; got ${raw.length}.`] };
}

/** Build a valid bank boleto line (fixtures and tests only — never for real payments). */
export function buildBankLine({ bank = '001', dueDate, amountCents, freeField }) {
  const factor = dueDate ? String(factorForDate(dueDate)).padStart(4, '0') : '0000';
  const amount = String(amountCents).padStart(10, '0');
  const free = String(freeField).padStart(25, '0').slice(-25);
  const partial = bank + '9' + factor + amount + free;
  const dv = mod11Bank(partial);
  const barcode = bank + '9' + dv + factor + amount + free;
  return bankBarcodeToLine(barcode);
}

/** Build a valid collection-slip line (fixtures and tests only). */
export function buildCollectionLine({ segment, valueId = '6', amountCents, issuerId, freeField }) {
  const amount = String(amountCents).padStart(11, '0');
  const issuer = String(issuerId).padStart(segment === 6 ? 8 : 4, '0');
  const free = String(freeField).padEnd(44 - 15 - issuer.length, '0').slice(0, 44 - 15 - issuer.length);
  const withoutDv = '8' + segment + valueId + amount + issuer + free;
  const module = collectionModule(valueId);
  const dv = module.fn(withoutDv);
  const barcode = withoutDv.slice(0, 3) + dv + withoutDv.slice(3);
  return collectionBarcodeToLine(barcode);
}

/** Format a line in the usual printed groups. */
export function formatLine(line) {
  const l = digitsOnly(line);
  if (l.length === 47)
    return `${l.slice(0, 5)}.${l.slice(5, 10)} ${l.slice(10, 15)}.${l.slice(15, 21)} ${l.slice(21, 26)}.${l.slice(26, 32)} ${l[32]} ${l.slice(33)}`;
  if (l.length === 48) return [0, 1, 2, 3].map((i) => `${l.slice(i * 12, i * 12 + 11)}-${l[i * 12 + 11]}`).join(' ');
  return l;
}
