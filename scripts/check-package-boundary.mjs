import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const projectConfig = JSON.parse(readFileSync(join(rootDir, 'project.config.json'), 'utf8'));
const miniProgramRoot = resolve(rootDir, projectConfig.miniprogramRoot || '.');
const ignores = Array.isArray(projectConfig.packOptions && projectConfig.packOptions.ignore)
  ? projectConfig.packOptions.ignore
  : [];
const ignoredFiles = new Set(
  ignores
    .filter((item) => item && item.type === 'file')
    .map((item) => String(item.value || '').replace(/^\.\//, ''))
);
const ignoredFolders = new Set(
  ignores
    .filter((item) => item && item.type === 'folder')
    .map((item) => String(item.value || '').replace(/^\.\//, '').replace(/\/$/, ''))
);

const requiredPreviewIgnores = [
  'ui-gacha.html',
  'ui-gacha-v2.html',
  'ui-gacha-v2-preview.png',
  'ui-gacha-v3.html',
  'ui-gacha-v3-preview.png'
];

const requiredDeveloperFileIgnores = [
  '.gitignore',
  'AGENTS.md',
  'CLAUDE.md',
  'CLOUDBASE_DEPLOY.md',
  'CLOUDFUNCTION_DEPLOY.md',
  'DESIGN_SYSTEM.md',
  'LAUNCH_TODO.md',
  'PRODUCT_STRATEGY.md',
  'PROJECT_SUMMARY.md',
  'README.md',
  'TODOS.md',
  'package.json',
  'package-lock.json',
  'project.private.config.json'
];

for (const file of requiredPreviewIgnores) {
  assert.ok(ignoredFiles.has(file), `${file} must be excluded from the Mini Program upload package`);
}

for (const file of requiredDeveloperFileIgnores) {
  assert.ok(ignoredFiles.has(file), `${file} must be excluded from the Mini Program upload package`);
}

for (const folder of ['cloudfunctions', 'knowledge', 'specs', 'node_modules']) {
  assert.ok(ignoredFolders.has(folder), `${folder}/ must be excluded from the Mini Program upload package`);
}

const riskyTopLevelFiles = readdirSync(miniProgramRoot, { withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => {
    const path = join(miniProgramRoot, entry.name);
    return { name: entry.name, size: statSync(path).size };
  })
  .filter(({ name, size }) => (
    name.endsWith('.html')
    || name.endsWith('-preview.png')
    || size > 1024 * 1024
  ));

for (const file of riskyTopLevelFiles) {
  assert.ok(
    ignoredFiles.has(file.name),
    `${basename(file.name)} (${file.size} bytes) is a non-runtime top-level asset and must be explicitly ignored`
  );
}

console.log(
  `Package boundary checks passed; ${requiredPreviewIgnores.length} preview assets and `
  + `${requiredDeveloperFileIgnores.length} developer-only files are explicitly excluded.`
);
