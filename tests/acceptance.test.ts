import { runAllAcceptanceTests } from '../server/tests/acceptanceSuite.ts';
import { runAuthenticationIntegrationTests } from '../server/tests/authentication.test.ts';
import { runWebPushTests } from '../server/tests/webPush.test.ts';
import { runTaskWorkflowTests } from '../server/tests/taskWorkflow.test.ts';
import { runStaticAssetsTests } from '../server/tests/staticAssets.test.ts';

const results = runAllAcceptanceTests();
let failed = 0;

console.log(`\n=== PulseGrid Universal Notification Engine Acceptance Tests (${results.length} Cases) ===\n`);
for (const r of results) {
  const icon = r.passed ? 'PASS' : 'FAIL';
  console.log(`[${icon}] #${String(r.id).padStart(2, '0')} ${r.name} -> ${r.detail}`);
  if (!r.passed) failed++;
}
console.log(`\nSummary: ${results.length - failed}/${results.length} passed.\n`);
if (failed > 0) process.exit(1);
await runAuthenticationIntegrationTests();
await runWebPushTests();
await runTaskWorkflowTests();
await runStaticAssetsTests();
