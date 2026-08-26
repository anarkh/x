import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Readiness gate: runs the static product checks that guard user-visible
// behavior (publish, detail, trust actions, comments, admin, privacy, content
// safety, sharing, map layout, permissions). These are code-level guards only;
// real WeChat DevTools and real-device verification are still required and are
// tracked in knowledge/development-verification.md and knowledge/release-readiness.md.
const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

const checks = [
  'scripts/check-publish-flow.mjs',
  'scripts/check-publish-spread.mjs',
  'scripts/check-detail-action-guards.mjs',
  'scripts/check-trust-insight.mjs',
  'scripts/check-comment-relay.mjs',
  'scripts/check-comment-moderation.mjs',
  'scripts/check-cloud-comment-order.mjs',
  'scripts/check-action-relay.mjs',
  'scripts/check-receiver-conversion.mjs',
  'scripts/check-share-message.mjs',
  'scripts/check-share-receiver.mjs',
  'scripts/check-share-receiver-action.mjs',
  'scripts/check-timeline-share.mjs',
  'scripts/check-viral-attribution.mjs',
  'scripts/check-viral-candidate.mjs',
  'scripts/check-candidate-flow.mjs',
  'scripts/check-admin-review.mjs',
  'scripts/check-admin-auth-errors.mjs',
  'scripts/check-store-permission-guards.mjs',
  'scripts/check-privacy-compliance.mjs',
  'scripts/check-data-retention.mjs',
  'scripts/check-content-safety.mjs',
  'scripts/check-me-state.mjs',
  'scripts/check-map-feed.mjs',
  'scripts/check-map-list-resilience.mjs',
  'scripts/check-modal-button-length.mjs',
  'scripts/check-performance-guards.mjs',
  'scripts/check-package-boundary.mjs',
  'scripts/check-devtools-smoke-access-behavior.mjs',
  'scripts/check-frontend-remediation.mjs',
  'scripts/check-backend-v2.mjs'
];

let failed = 0;
for (const check of checks) {
  const result = spawnSync(process.execPath, ['--no-warnings', join(rootDir, check)], {
    cwd: rootDir,
    stdio: 'inherit'
  });
  if (result.status !== 0) {
    failed += 1;
    console.error(`Readiness check failed: ${check}`);
  }
}

if (failed > 0) {
  console.error(`Readiness gate failed: ${failed} of ${checks.length} checks did not pass.`);
  process.exit(1);
}

console.log(`Readiness gate OK: ${checks.length} product checks passed.`);
