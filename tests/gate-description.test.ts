import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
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

test('instruction files and docs do not describe no-mistakes as the current gate', async () => {
  const files = [
    ...['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md', 'README.md'].map((name) => join(root, name)),
    ...await markdownFiles(join(root, 'docs'))
  ].filter((path) => !/(^|\/)CHANGELOG[^/]*$/i.test(path));
  const offenders: string[] = [];
  for (const path of files) {
    let text: string;
    try { text = await readFile(path, 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    text.split('\n').forEach((line, index) => {
      const lower = line.toLowerCase();
      if (gatePhrases.some((phrase) => lower.includes(phrase))) offenders.push(`${relative(root, path)}:${index + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], 'Describe the gate as the repository check command plus independent review');
});
