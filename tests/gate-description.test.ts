import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const gateName = /(?<![\w/-])no-mistakes(?![\w-])/i;

async function markdownFiles(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await markdownFiles(path));
    else if (/\.(md|markdown)$/i.test(entry.name)) found.push(path);
  }
  return found;
}

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

async function findOffenders(base: string): Promise<string[]> {
  const docs = (await exists(join(base, 'docs'))) ? await markdownFiles(join(base, 'docs')) : [];
  const files = [
    ...['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md', 'README.md'].map((name) => join(base, name)),
    ...docs.filter((path) => !relative(join(base, 'docs'), path).startsWith('design/'))
  ].filter((path) => !/^CHANGELOG(\.[^.]+)?$/i.test(basename(path)));
  const offenders: string[] = [];
  for (const path of files) {
    if (!(await exists(path))) continue;
    (await readFile(path, 'utf8')).split('\n').forEach((line, index) => {
      if (gateName.test(line)) offenders.push(`${relative(base, path)}:${index + 1}: ${line.trim()}`);
    });
  }
  if (await exists(join(base, '.no-mistakes.yaml'))) offenders.push('.no-mistakes.yaml: file exists');
  return offenders;
}

test('instruction files and docs do not name the retired gate', async () => {
  assert.deepEqual(await findOffenders(root), [], 'Describe the gate as the repository check command plus independent review');
});

test('an emphasized gate command is flagged', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-gate-'));
  try {
    await writeFile(join(temporary, 'README.md'), "The maintainer's merge gate runs **no-mistakes** and an independent review.\n");
    assert.equal((await findOffenders(temporary)).length, 1);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

async function offendersFor(files: Record<string, string>): Promise<string[]> {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-gate-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(temporary, name)), { recursive: true });
      await writeFile(join(temporary, name), content);
    }
    return await findOffenders(temporary);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

test('a gate name after a dot is flagged', async () => {
  assert.equal((await offendersFor({ 'README.md': 'Configure it in .no-mistakes.yaml first.\n' })).length, 1);
});

test('markdown and md files in any letter case are scanned', async () => {
  const found = await offendersFor({
    'docs/guide.markdown': 'Run no-mistakes here.\n',
    'docs/Other.MD': 'Run no-mistakes here.\n',
    'docs/Third.Markdown': 'Run no-mistakes here.\n'
  });
  assert.equal(found.length, 3);
});

test('only real changelog files are skipped', async () => {
  assert.deepEqual(await offendersFor({
    'docs/CHANGELOG.md': 'no-mistakes\n',
    'docs/changelog': 'no-mistakes\n',
    'docs/design/plan.md': 'no-mistakes\n'
  }), []);
  assert.equal((await offendersFor({ 'docs/CHANGELOG-notes.md': 'no-mistakes\n' })).length, 1);
  assert.equal((await offendersFor({ 'docs/changelog-guide.md': 'no-mistakes\n' })).length, 1);
});
