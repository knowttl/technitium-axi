import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface LeafTarget {
  readonly contract?: boolean;
  readonly journeys?: readonly string[];
  readonly netnsTests?: readonly string[];
  readonly unitTests?: readonly string[];
}

export interface SelectivePlan {
  readonly mode: 'skip' | 'selective' | 'full';
  readonly reason: string;
  readonly files: readonly string[];
  readonly triggers: readonly string[];
  readonly typecheck: boolean;
  readonly checkGenerated: boolean;
  readonly contract: boolean;
  readonly journeys: readonly string[];
  readonly netnsTests: readonly string[];
  readonly unitTests: readonly string[];
}

export const DOCS_ONLY_FILES: ReadonlySet<string> = new Set([
  'README.md',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
]);

export const REQUIRED_PACKAGE_DOCS: ReadonlySet<string> = new Set([
  'README.md',
]);

export const FULL_SUITE_FILES: ReadonlySet<string> = new Set([
  '.gitattributes',
  '.gitignore',
  '.no-mistakes.yaml',
  '.node-version',
  '.npmrc',
  '.nvmrc',
  '.release-please-manifest.json',
  'LICENSE',
  'axi-credential.schema.json',
  'bin/technitium-axi.js',
  'command-inventory.json',
  'package-lock.json',
  'package.json',
  'release-please-config.json',
  'scripts/artium-journey.ts',
  'scripts/artium-server.ts',
  'scripts/closure-journey.ts',
  'scripts/credential-journey.ts',
  'scripts/dist.d.ts',
  'scripts/inventory.ts',
  'scripts/journey-pool.ts',
  'scripts/journey-types.ts',
  'scripts/journey.ts',
  'scripts/limit.ts',
  'scripts/netns.Dockerfile',
  'scripts/netns.ts',
  'scripts/package-contract.ts',
  'scripts/read-journey.ts',
  'scripts/read-matrix.ts',
  'scripts/record-shapes.ts',
  'scripts/run-journeys.ts',
  'scripts/test-selective.ts',
  'scripts/tsconfig.json',
  'scripts/vendor-fixture.ts',
  'scripts/write-journey.ts',
  'src/catalogue.ts',
  'src/cli.ts',
  'src/configuration.ts',
  'src/credentials.ts',
  'src/errors.ts',
  'src/private-file.ts',
  'src/read-contracts.ts',
  'src/reads.ts',
  'src/routing.ts',
  'src/vendor.ts',
  'src/write-contracts.ts',
  'src/writes.ts',
  'tsconfig.json',
]);

export const FULL_SUITE_PREFIXES = [
  'tests/fixtures/',
  '.github/',
] as const;

export const LEAF_TARGETS: Readonly<Record<string, LeafTarget>> = {
  'src/cluster.ts': {
    contract: true,
    journeys: ['B5.03', 'B6.01'],
  },
  'src/archive-contract.ts': {
    contract: true,
    journeys: ['B2.04', 'B3.04', 'B4.02', 'B4.03', 'B5.CR-010', 'B6.01'],
    netnsTests: ['tests/apps-restore.test.ts'],
  },
  'scripts/admin-accounts-journey.ts': {
    journeys: ['B5.admin-accounts', 'B6.01'],
  },
  'scripts/apps-restore-journey.ts': {
    journeys: ['B5.CR-010', 'B6.01'],
    netnsTests: ['tests/apps-restore.test.ts'],
  },
  'scripts/cluster-journey.ts': {
    journeys: ['B5.03', 'B6.01'],
  },
  'scripts/dhcp-journey.ts': {
    journeys: ['B4.dhcp', 'B6.01'],
  },
  'scripts/dnssec-journey.ts': {
    journeys: ['B3.dnssec', 'B6.01'],
  },
  'scripts/lists-cache-journey.ts': {
    journeys: ['B3.lists-cache', 'B6.01'],
  },
  'scripts/monitor-journey.ts': {
    journeys: ['B2.05', 'B6.01'],
  },
  'scripts/resolve-journey.ts': {
    journeys: ['B3.lists-cache', 'B6.01'],
  },
  'scripts/settings-journey.ts': {
    journeys: ['B4.01', 'B4.02', 'B4.03', 'B4.OP-080', 'B4.OP-082', 'B4.OP-083', 'B4.OP-136', 'B4.OP-137', 'B6.01'],
  },
  'scripts/sso-ldap-journey.ts': {
    journeys: ['B5.sso-ldap', 'B6.01'],
  },
  'scripts/users-journey.ts': {
    journeys: ['B5.01', 'B5.02', 'B5.CR-010', 'B6.01'],
  },
  'scripts/zone-journey.ts': {
    journeys: ['B6.01'],
    netnsTests: ['tests/zone-writes.test.ts'],
  },
  'tests/apps-restore.test.ts': {
    netnsTests: ['tests/apps-restore.test.ts'],
  },
  'tests/journey.test.ts': {
    netnsTests: ['tests/journey.test.ts'],
  },
  'tests/private-file.test.ts': {
    unitTests: ['tests/private-file.test.ts'],
  },
  'tests/test-selective.test.ts': {
    unitTests: ['tests/test-selective.test.ts'],
  },
  'tests/vendor.test.ts': {
    unitTests: ['tests/vendor.test.ts'],
  },
  'tests/zone-writes.test.ts': {
    netnsTests: ['tests/zone-writes.test.ts'],
  },
};

const HOST_UNIT_TESTS = [
  'tests/vendor.test.ts',
  'tests/private-file.test.ts',
  'tests/test-selective.test.ts',
] as const;

const NETNS_FULL_TESTS = [
  'tests/journey.test.ts',
  'tests/zone-writes.test.ts',
  'tests/apps-restore.test.ts',
] as const;

const normalizePath = (file: string): string =>
  file.trim().replaceAll('\\', '/').replace(/^\.\//, '');

export const isDocsOnlyFile = (file: string, exists: (path: string) => boolean = () => true): boolean => {
  if (REQUIRED_PACKAGE_DOCS.has(file)) return exists(file);
  return DOCS_ONLY_FILES.has(file) || (file.startsWith('docs/') && file.endsWith('.md'));
};

export const isFullSuiteTrigger = (file: string): boolean =>
  FULL_SUITE_FILES.has(file) || FULL_SUITE_PREFIXES.some(prefix => file.startsWith(prefix));

export function planSelective(
  changedFiles: readonly string[],
  exists: (path: string) => boolean = path => existsSync(join(process.cwd(), path)),
): SelectivePlan {
  const files = [...new Set(changedFiles.map(normalizePath).filter(Boolean))].sort();
  if (files.length === 0) {
    return {
      mode: 'skip',
      reason: 'no changed files against base ref',
      files,
      triggers: [],
      typecheck: false,
      checkGenerated: false,
      contract: false,
      journeys: [],
      netnsTests: [],
      unitTests: [],
    };
  }
  if (files.every(file => isDocsOnlyFile(file, exists))) {
    return {
      mode: 'skip',
      reason: 'docs-only diff; skipping netns, journey, and unit tests',
      files,
      triggers: [],
      typecheck: false,
      checkGenerated: false,
      contract: false,
      journeys: [],
      netnsTests: [],
      unitTests: [],
    };
  }
  const triggers: string[] = [];
  for (const file of files) {
    if (isDocsOnlyFile(file, exists)) continue;
    if (isFullSuiteTrigger(file) || !Object.hasOwn(LEAF_TARGETS, file)) {
      triggers.push(file);
    }
  }
  if (triggers.length > 0) {
    return {
      mode: 'full',
      reason: `shared, core, config, fixture, or unmapped files changed: ${triggers.join(', ')}`,
      files,
      triggers,
      typecheck: true,
      checkGenerated: true,
      contract: true,
      journeys: ['*'],
      netnsTests: [...NETNS_FULL_TESTS],
      unitTests: [...HOST_UNIT_TESTS],
    };
  }
  let contract = false;
  const journeys = new Set<string>();
  const netnsTests = new Set<string>();
  const unitTests = new Set<string>();
  for (const file of files) {
    const target = LEAF_TARGETS[file];
    if (!target) continue;
    if (target.contract) contract = true;
    for (const task of target.journeys ?? []) journeys.add(task);
    for (const testFile of target.netnsTests ?? []) netnsTests.add(testFile);
    for (const testFile of target.unitTests ?? []) unitTests.add(testFile);
  }
  return {
    mode: 'selective',
    reason: 'diff touches only mapped leaf files',
    files,
    triggers: [],
    typecheck: true,
    checkGenerated: true,
    contract,
    journeys: [...journeys],
    netnsTests: [...netnsTests],
    unitTests: [...unitTests],
  };
}

function gitErrorDetail(args: readonly string[], result: { status: number | null; error?: Error | undefined; stderr: string | null }): string {
  return result.error?.message || (result.stderr ?? '').trim() || `git ${args[0] ?? ''} exited with status ${result.status}`;
}

function gitLines(args: string[]): { ok: true; lines: string[] } | { ok: false; error: string } {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    return { ok: false, error: gitErrorDetail(args, result) };
  }
  return { ok: true, lines: (result.stdout ?? '').split('\0').filter(Boolean) };
}

function detectChangedFiles(baseRef: string): { ok: true; files: string[] } | { ok: false; error: string } {
  const mergeBaseArgs = ['merge-base', baseRef, 'HEAD'];
  const mergeBase = spawnSync('git', mergeBaseArgs, { encoding: 'utf8' });
  if (mergeBase.error || mergeBase.status !== 0) {
    return { ok: false, error: gitErrorDetail(mergeBaseArgs, mergeBase) };
  }
  const base = (mergeBase.stdout ?? '').trim();
  const diff = gitLines(['diff', '--no-renames', '--name-only', '-z', base]);
  if (!diff.ok) return diff;
  const untracked = gitLines(['ls-files', '--others', '--exclude-standard', '-z']);
  if (!untracked.ok) return untracked;
  return { ok: true, files: [...diff.lines, ...untracked.lines] };
}

function runCommand(command: string, args: string[], extraEnv?: NodeJS.ProcessEnv): number {
  console.error(`selective: running ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}),
  });
  if (result.error) {
    console.error(`selective: failed to launch ${command}: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

function executePlan(plan: SelectivePlan): number {
  console.error(`selective: mode=${plan.mode} (${plan.reason})`);
  console.error(`selective: changed files (${plan.files.length}): ${plan.files.join(', ') || '(none)'}`);
  if (plan.mode === 'skip') {
    console.error('selective: skipping typecheck, check:generated, netns tier, journey suite, and unit tests');
    return 0;
  }
  if (plan.typecheck) {
    const status = runCommand('npm', ['run', 'typecheck']);
    if (status !== 0) return status;
  }
  if (plan.checkGenerated) {
    const status = runCommand('npm', ['run', 'check:generated']);
    if (status !== 0) return status;
  }
  const requireNetnsEnv = { TECHNITIUM_AXI_TEST_REQUIRE_NETNS: '1' };
  if (plan.mode === 'full') {
    const netnsStatus = runCommand(
      process.execPath,
      ['scripts/netns.ts', 'sh', '-c', 'npm test && node --test tests/journey.test.ts'],
      requireNetnsEnv,
    );
    if (netnsStatus !== 0) return netnsStatus;
    return runCommand(process.execPath, ['--test', ...HOST_UNIT_TESTS]);
  }
  if (plan.unitTests.length > 0) {
    const status = runCommand(process.execPath, ['--test', ...plan.unitTests]);
    if (status !== 0) return status;
  } else {
    console.error('selective: skipping unrelated host unit tests');
  }
  const netnsCommands: string[] = [];
  if (plan.contract) netnsCommands.push('npm run test:contract');
  if (plan.journeys.length > 0) netnsCommands.push(`node scripts/run-journeys.ts ${plan.journeys.join(' ')}`);
  if (plan.netnsTests.length > 0) netnsCommands.push(`node --test ${plan.netnsTests.join(' ')}`);
  if (netnsCommands.length > 0) {
    const status = runCommand(process.execPath, ['scripts/netns.ts', 'sh', '-c', netnsCommands.join(' && ')], requireNetnsEnv);
    if (status !== 0) return status;
  } else {
    console.error('selective: skipping netns tier and journey suite (diff cannot affect packaged journeys)');
  }
  return 0;
}

function parseCli(argv: readonly string[]): { baseRef: string; dryRun: boolean } {
  let baseRef = process.env.SELECTIVE_BASE ?? 'origin/main';
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--base') {
      const value = argv[++i];
      if (!value) throw new Error('--base requires a git ref');
      baseRef = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { baseRef, dryRun };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { baseRef, dryRun } = parseCli(process.argv.slice(2));
  const detected = detectChangedFiles(baseRef);
  const plan: SelectivePlan = detected.ok
    ? planSelective(detected.files)
    : {
        mode: 'full',
        reason: `git diff unavailable (${detected.error}); falling back to full suite`,
        files: [],
        triggers: [],
        typecheck: true,
        checkGenerated: true,
        contract: true,
        journeys: ['*'],
        netnsTests: [...NETNS_FULL_TESTS],
        unitTests: [...HOST_UNIT_TESTS],
      };
  if (dryRun) {
    console.log(JSON.stringify(plan, null, 2));
  } else {
    process.exitCode = executePlan(plan);
  }
}
