import { runAllAcceptanceTests } from '../server/tests/acceptanceSuite.ts';

const results = runAllAcceptanceTests();
let failed = 0;

console.log('\n=== PulseGrid Universal Notification Engine Acceptance Tests (20 Cases) ===\n');
for (const r of results) {
  const icon = r.passed ? 'PASS' : 'FAIL';
  console.log(`[${icon}] #${String(r.id).padStart(2, '0')} ${r.name} -> ${r.detail}`);
  if (!r.passed) failed++;
}
console.log(`\nSummary: ${results.length - failed}/${results.length} passed.\n`);
process.exit(failed > 0 ? 1 : 0);
