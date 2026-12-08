import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const gatePhrases = [
  'no-mistakes gate',
  'no-mistakes pipeline',
  'no-mistakes test step',
  'no-mistakes lint step',
  'no-mistakes review',
  'no-mistakes runs',
  'runs no-mistakes',
  'no-mistakes validates',
  'validated by no-mistakes',
  'gated by no-mistakes',
  'merge through no-mistakes',
  'push through no-mistakes',
  'git push no-mistakes'
];

async function markdownFiles(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await markdownFiles(path));
    else if (entry.name.endsWith('.md')) found.push(path);
  }
  return found;
}

async function findOffenders(base: string): Promise<string[]> {
  let docs: string[] = [];
  try { docs = await markdownFiles(join(base, 'docs')); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const files = [
    ...['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md', 'README.md'].map((name) => join(base, name)),
    ...docs
  ].filter((path) => !/(^|\/)CHANGELOG[^/]*$/i.test(path));
  const offenders: string[] = [];
  for (const path of files) {
    let text: string;
    try { text = await readFile(path, 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    text.split('\n').forEach((line, index) => {
      const lower = line.replaceAll('`', '').toLowerCase();
      if (gatePhrases.some((phrase) => lower.includes(phrase))) offenders.push(`${relative(base, path)}:${index + 1}: ${line.trim()}`);
    });
  }
  return offenders;
}

test('instruction files and docs do not describe no-mistakes as the current gate', async () => {
  assert.deepEqual(await findOffenders(root), [], 'Describe the gate as the repository check command plus independent review');
});

test('a gate sentence naming no-mistakes in place of the check command is flagged', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-gate-'));
  try {
    await writeFile(join(temporary, 'README.md'), "The maintainer's merge gate runs `no-mistakes` and an independent review.\n");
    assert.equal((await findOffenders(temporary)).length, 1);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('an emphasized gate command is flagged', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-gate-'));
  try {
    await writeFile(join(temporary, 'README.md'), "The maintainer's merge gate runs **no-mistakes** and an independent review.\n");
    assert.equal((await findOffenders(temporary)).length, 1);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('the check command prepares the dependency cache', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.match(manifest.scripts['test:selective'] ?? '', /npm run prepare:cache/);
});
