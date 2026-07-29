import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const knowledgeDir = join(rootDir, 'knowledge');
const requiredArticles = [
  'AGENTS.md',
  'index.md',
  'log.md',
  'product-overview.md',
  'user-journeys.md',
  'architecture.md',
  'data-model.md',
  'trust-safety.md',
  'privacy-security.md',
  'sharing-attribution.md',
  'design-ui.md',
  'development-verification.md',
  'deployment-operations.md',
  'release-readiness.md'
];

assert.ok(existsSync(knowledgeDir), 'knowledge/ should exist.');

for (const article of requiredArticles) {
  assert.ok(existsSync(join(knowledgeDir, article)), `Missing knowledge article: ${article}`);
}

const articles = readdirSync(knowledgeDir)
  .filter((name) => name.endsWith('.md'))
  .sort();
const articleStems = new Set(articles.map((name) => name.slice(0, -3)));
const indexSource = readFileSync(join(knowledgeDir, 'index.md'), 'utf8');
const indexTargets = new Set();

for (const article of articles) {
  const source = readFileSync(join(knowledgeDir, article), 'utf8');
  assert.match(source, /^# \S/m, `${article} should have one visible H1 title.`);
  assert.ok(source.trim().length >= 80, `${article} should contain durable project knowledge.`);

  // Ignore wikilinks inside inline code spans so documentation examples such as
  // `[[文件名|显示名称]]` are not treated as real links.
  const scannable = source.replace(/`[^`]*`/g, '');
  const links = scannable.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g);
  for (const match of links) {
    const target = match[1].trim();
    assert.ok(articleStems.has(target), `${article} has an unresolved wikilink: [[${target}]]`);
    if (article === 'index.md') {
      indexTargets.add(target);
    }
  }
}

for (const article of articles) {
  const stem = article.slice(0, -3);
  if (stem === 'index') {
    continue;
  }
  assert.ok(indexTargets.has(stem), `knowledge/index.md should link to ${article}.`);
}

console.log(`Knowledge base OK: ${articles.length} articles checked.`);
