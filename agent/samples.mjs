// Fictitious Brazilian bills used by the demos. Every line below is SYNTHETIC: it is built from
// the FEBRABAN layout with valid check digits but does not correspond to any real boleto,
// company account or person. Do not pay these lines in production.
import { buildBankLine, buildCollectionLine } from './boleto.mjs';

export const SAMPLE_BILLS = [
  {
    key: 'electricity',
    label: 'Electricity bill · Conta de luz (synthetic, segment 3)',
    kind: 'collection',
    brlCents: 18_740,
    dueDate: '2026-12-18',
    line: buildCollectionLine({ segment: 3, valueId: '8', amountCents: 18_740, issuerId: '0048', freeField: '2026121800073519200460183' }),
  },
  {
    key: 'water',
    label: 'Water bill · Conta de água (synthetic, segment 2)',
    kind: 'collection',
    brlCents: 8_932,
    dueDate: '2026-12-21',
    line: buildCollectionLine({ segment: 2, valueId: '6', amountCents: 8_932, issuerId: '0219', freeField: '2026122100519338040217766' }),
  },
  {
    key: 'rent',
    label: 'Rent boleto · Boleto de aluguel (synthetic, bank 341)',
    kind: 'bank',
    brlCents: 95_000,
    dueDate: '2026-12-20',
    line: buildBankLine({ bank: '341', dueDate: '2026-12-20', amountCents: 95_000, freeField: '1090004587201238804421000' }),
  },
];
