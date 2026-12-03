import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DOCS_ONLY_FILES,
  FULL_SUITE_FILES,
  FULL_SUITE_PREFIXES,
  LEAF_TARGETS,
  isDocsOnlyFile,
  isFullSuiteTrigger,
  planSelective,
} from '../scripts/test-selective.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const selectiveScript = fileURLToPath(new URL('../scripts/test-selective.ts', import.meta.url));
const gitAvailable = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;

test('empty diff skips all checks', () => {
  const plan = planSelective([]);
  assert.equal(plan.mode, 'skip');
  assert.equal(plan.typecheck, false);
  assert.equal(plan.checkGenerated, false);
  assert.equal(plan.contract, false);
  assert.deepEqual(plan.journeys, []);
  assert.deepEqual(plan.netnsTests, []);
  assert.deepEqual(plan.unitTests, []);
});

test('docs-only content edits skip tests and say so', () => {
  const plan = planSelective(['README.md', 'CONTRIBUTING.md', 'docs/offline-checks.md', 'docs/reads.md'], () => true);
  assert.equal(plan.mode, 'skip');
  assert.match(plan.reason, /docs-only/);
  assert.equal(plan.typecheck, false);
  assert.equal(plan.checkGenerated, false);
  assert.deepEqual(plan.journeys, []);
  assert.deepEqual(plan.netnsTests, []);
  assert.deepEqual(plan.unitTests, []);
});

test('deleting or moving required package README.md triggers the full suite', () => {
  const deleted = planSelective(['README.md'], () => false);
  assert.equal(deleted.mode, 'full');
  assert.deepEqual(deleted.triggers, ['README.md']);

  const moved = planSelective(['README.md', 'docs/README.md'], path => path === 'docs/README.md');
  assert.equal(moved.mode, 'full');
  assert.deepEqual(moved.triggers, ['README.md']);
});

test('leaf source file runs its affected contract, domain journey, and B6.01 closure journey', () => {
  const plan = planSelective(['src/cluster.ts']);
  assert.equal(plan.mode, 'selective');
  assert.equal(plan.typecheck, true);
  assert.equal(plan.checkGenerated, true);
  assert.equal(plan.contract, true);
  assert.deepEqual(plan.journeys, ['B5.03', 'B6.01']);
  assert.deepEqual(plan.netnsTests, []);
  assert.deepEqual(plan.unitTests, []);
});

test('archive-contract and apps-restore-journey include B4.03 and B5.CR-010', () => {
  const archivePlan = planSelective(['src/archive-contract.ts']);
  assert.equal(archivePlan.mode, 'selective');
  assert.equal(archivePlan.contract, true);
  assert.deepEqual(archivePlan.journeys, ['B2.04', 'B3.04', 'B4.02', 'B4.03', 'B5.CR-010', 'B6.01']);
  assert.deepEqual(archivePlan.netnsTests, ['tests/apps-restore.test.ts']);

  const helperPlan = planSelective(['scripts/apps-restore-journey.ts']);
  assert.equal(helperPlan.mode, 'selective');
  assert.deepEqual(helperPlan.journeys, ['B5.CR-010', 'B6.01']);
  assert.deepEqual(helperPlan.netnsTests, ['tests/apps-restore.test.ts']);
});

test('tests/journey.test.ts runs in the isolated netns tier rather than on the host', () => {
  const plan = planSelective(['tests/journey.test.ts']);
  assert.equal(plan.mode, 'selective');
  assert.deepEqual(plan.netnsTests, ['tests/journey.test.ts']);
  assert.deepEqual(plan.unitTests, []);
});

test('shared read implementation src/reads.ts falls back to full suite', () => {
  const plan = planSelective(['src/reads.ts']);
  assert.equal(plan.mode, 'full');
  assert.deepEqual(plan.triggers, ['src/reads.ts']);
});

test('leaf host unit test skips netns and journeys', () => {
  const plan = planSelective(['tests/vendor.test.ts']);
  assert.equal(plan.mode, 'selective');
  assert.equal(plan.typecheck, true);
  assert.equal(plan.checkGenerated, true);
  assert.equal(plan.contract, false);
  assert.deepEqual(plan.journeys, []);
  assert.deepEqual(plan.netnsTests, []);
  assert.deepEqual(plan.unitTests, ['tests/vendor.test.ts']);
});

test('multiple leaf files union their targets alongside docs changes', () => {
  const plan = planSelective(['src/cluster.ts', 'scripts/dhcp-journey.ts', 'docs/reads.md']);
  assert.equal(plan.mode, 'selective');
  assert.equal(plan.contract, true);
  assert.deepEqual(plan.journeys, ['B4.dhcp', 'B6.01', 'B5.03']);
  assert.deepEqual(plan.netnsTests, []);
  assert.deepEqual(plan.unitTests, []);
});

test('every explicit fallback file triggers the full suite', () => {
  for (const file of FULL_SUITE_FILES) {
    const plan = planSelective([file]);
    assert.equal(plan.mode, 'full', `expected full fallback for ${file}`);
    assert.deepEqual(plan.triggers, [file]);
  }
});

test('fixtures and workflow prefixes trigger the full suite', () => {
  for (const prefix of FULL_SUITE_PREFIXES) {
    const sample = `${prefix}example.json`;
    const plan = planSelective([sample]);
    assert.equal(plan.mode, 'full', `expected full fallback for ${sample}`);
    assert.deepEqual(plan.triggers, [sample]);
  }
});

test('shared file overrides leaf file and triggers the full suite', () => {
  const plan = planSelective(['src/cluster.ts', 'src/errors.ts']);
  assert.equal(plan.mode, 'full');
  assert.deepEqual(plan.triggers, ['src/errors.ts']);
});

test('unmapped or newly added files fall back to the full suite', () => {
  const plan = planSelective(['src/future-module.ts']);
  assert.equal(plan.mode, 'full');
  assert.deepEqual(plan.triggers, ['src/future-module.ts']);
});

test('classification sets are disjoint and reference existing repository files', () => {
  for (const file of FULL_SUITE_FILES) {
    assert.equal(Object.hasOwn(LEAF_TARGETS, file), false, `${file} must not be in both FULL_SUITE_FILES and LEAF_TARGETS`);
    assert.equal(isDocsOnlyFile(file), false, `${file} must not be both docs-only and full-suite`);
    assert.equal(existsSync(join(root, file)), true, `missing file in FULL_SUITE_FILES: ${file}`);
  }
  for (const file of Object.keys(LEAF_TARGETS)) {
    assert.equal(isFullSuiteTrigger(file), false, `${file} must not be in both LEAF_TARGETS and full-suite triggers`);
    assert.equal(isDocsOnlyFile(file), false, `${file} must not be both docs-only and a leaf target`);
    assert.equal(existsSync(join(root, file)), true, `missing file in LEAF_TARGETS: ${file}`);
  }
  for (const file of DOCS_ONLY_FILES) {
    assert.equal(existsSync(join(root, file)), true, `missing file in DOCS_ONLY_FILES: ${file}`);
  }
});

test('renaming a shared fixture or README.md to docs triggers the full suite', { skip: !gitAvailable && 'git is unavailable in PATH' }, async () => {
  const repo = await mkdtemp(join(tmpdir(), 'technitium-selective-rename-'));
  try {
    const git = (args: string[]) => {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    };
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.test']);
    git(['config', 'user.name', 'Test']);
    await mkdir(join(repo, 'tests', 'fixtures'), { recursive: true });
    await writeFile(join(repo, 'tests', 'fixtures', 'setup.json'), '{"version":"1.0.0"}\n');
    await writeFile(join(repo, 'README.md'), '# package readme\n');
    git(['add', '.']);
    git(['commit', '-m', 'base']);
    await mkdir(join(repo, 'docs'), { recursive: true });
    git(['mv', 'tests/fixtures/setup.json', 'docs/setup.md']);
    git(['commit', '-m', 'rename fixture to docs']);
    const fixtureResult = spawnSync(
      process.execPath,
      [selectiveScript, '--dry-run', '--base', 'HEAD~1'],
      { cwd: repo, encoding: 'utf8' },
    );
    assert.equal(fixtureResult.status, 0, fixtureResult.stderr);
    const fixturePlan = JSON.parse(fixtureResult.stdout) as { mode: string; triggers: string[]; files: string[] };
    assert.equal(fixturePlan.mode, 'full');
    assert.deepEqual(fixturePlan.triggers, ['tests/fixtures/setup.json']);
    assert.deepEqual(fixturePlan.files, ['docs/setup.md', 'tests/fixtures/setup.json']);

    git(['mv', 'README.md', 'docs/README.md']);
    git(['commit', '-m', 'move README into docs']);
    const readmeResult = spawnSync(
      process.execPath,
      [selectiveScript, '--dry-run', '--base', 'HEAD~1'],
      { cwd: repo, encoding: 'utf8' },
    );
    assert.equal(readmeResult.status, 0, readmeResult.stderr);
    const readmePlan = JSON.parse(readmeResult.stdout) as { mode: string; triggers: string[]; files: string[] };
    assert.equal(readmePlan.mode, 'full');
    assert.deepEqual(readmePlan.triggers, ['README.md']);
    assert.deepEqual(readmePlan.files, ['README.md', 'docs/README.md']);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('CLI --dry-run falls back to full suite when base ref is invalid', () => {
  const result = spawnSync(
    process.execPath,
    [selectiveScript, '--dry-run', '--base', 'refs/heads/nonexistent-selective-base'],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout) as { mode: string; reason: string };
  assert.equal(plan.mode, 'full');
  assert.match(plan.reason, /git diff unavailable/);
});

test('CLI --dry-run falls back cleanly when git is unavailable', () => {
  const result = spawnSync(
    process.execPath,
    [selectiveScript, '--dry-run'],
    { cwd: root, encoding: 'utf8', env: { PATH: '' } },
  );
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout) as { mode: string; reason: string };
  assert.equal(plan.mode, 'full');
  assert.match(plan.reason, /git diff unavailable/);
});
