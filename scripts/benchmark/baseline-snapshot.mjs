import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REPO_ROOT,
  evaluateFromGitRef,
  evaluateWorkspaceBenchmark,
} from './run-benchmark.mjs';

const __filename = fileURLToPath(import.meta.url);

async function main() {
  const args = process.argv.slice(2);
  const refIdx = args.indexOf('--baseline-ref');
  const fromGitIdx = args.indexOf('--from-git');
  const gitRef =
    refIdx >= 0 ? args[refIdx + 1] : fromGitIdx >= 0 ? args[fromGitIdx + 1] : null;

  const snapshot = gitRef
    ? await evaluateFromGitRef(gitRef, REPO_ROOT)
    : await evaluateWorkspaceBenchmark(REPO_ROOT, REPO_ROOT);

  const reportsDir = path.join(REPO_ROOT, 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const outPath = path.join(reportsDir, 'baseline-metrics.json');
  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');

  console.log('Captured authentic pre-M3 baseline metrics ->', outPath);
  console.log('Git HEAD:', snapshot.gitHead);
  console.log('Overall Baseline Metrics:', JSON.stringify(snapshot.metrics.overall, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
