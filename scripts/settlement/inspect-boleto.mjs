// Validate and decode a Brazilian bill line offline: `npm run boleto -- "<line or barcode>"`.
// With no argument it prints the three SYNTHETIC demo bills.
import { formatLine, parseBoleto } from '../../agent/boleto.mjs';
import { SAMPLE_BILLS } from '../../agent/samples.mjs';

const inputs = process.argv.slice(2).length ? process.argv.slice(2).map((line) => ({ label: 'input', line })) : SAMPLE_BILLS;
let bad = 0;
for (const { label, line } of inputs) {
  const r = parseBoleto(line);
  console.log(`\n${label}\n  ${r.valid ? formatLine(r.line) : line}`);
  console.log(JSON.stringify(r, null, 2).replace(/^/gm, '  '));
  if (!r.valid) bad++;
}
process.exitCode = bad ? 1 : 0;
