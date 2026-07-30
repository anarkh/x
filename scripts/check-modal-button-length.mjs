import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// WeChat wx.showModal rejects (fail callback, no modal shown) when confirmText
// or cancelText exceeds 4 Chinese characters. That failure is silent unless the
// fail branch surfaces it, so an over-length label reads as a dead button. This
// guard scans source for showModal button labels and enforces the limit.
const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const scanDirs = ['pages', 'utils', 'cloudfunctions'];
const MAX_CHINESE = 4;

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) {
      continue;
    }
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...walk(full));
    } else if (entry.endsWith('.js')) {
      files.push(full);
    }
  }
  return files;
}

// Count Chinese characters the way WeChat measures the limit.
function chineseCount(text) {
  const matches = text.match(/[一-鿿]/g);
  return matches ? matches.length : 0;
}

const violations = [];
const buttonKeyPattern = /\b(confirmText|cancelText)\s*:\s*'([^']*)'/g;

for (const file of scanDirs.flatMap((dir) => walk(join(rootDir, dir)))) {
  const source = readFileSync(file, 'utf8');
  // Only enforce inside showModal call sites; other confirmText fields (e.g.
  // custom card actions) are not bound by the showModal limit.
  if (!source.includes('showModal')) {
    continue;
  }
  const rel = file.slice(rootDir.length + 1);
  const showModalRegions = [];
  let idx = source.indexOf('showModal');
  while (idx !== -1) {
    showModalRegions.push([idx, idx + 400]);
    idx = source.indexOf('showModal', idx + 1);
  }
  let match;
  while ((match = buttonKeyPattern.exec(source)) !== null) {
    const inShowModal = showModalRegions.some(
      ([start, end]) => match.index >= start && match.index <= end
    );
    if (!inShowModal) {
      continue;
    }
    const [, key, value] = match;
    const count = chineseCount(value);
    if (count > MAX_CHINESE) {
      violations.push(`${rel}: ${key}: '${value}' has ${count} Chinese chars (max ${MAX_CHINESE})`);
    }
  }
}

assert.equal(
  violations.length,
  0,
  `wx.showModal button labels exceeding ${MAX_CHINESE} Chinese characters silently fail (no modal shown):\n- ${violations.join('\n- ')}`
);

console.log('Modal button length checks passed.');
