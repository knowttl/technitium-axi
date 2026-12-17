import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import type { RunOptions, RunResult, DiscoveryOutput } from './journey-types.ts';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, cp, lstat, mkdtemp, mkdir, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, loadavg, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import { decode } from '@toon-format/toon';
import { fakeVendors } from './vendor-fixture.ts';
import { credentialJourney, credentialTasks } from './credential-journey.ts';
import { readJourney, readTasks, monitorTasks } from './read-journey.ts';
import { writeJourney, writeTasks } from './write-journey.ts';
import { closureJourney } from './closure-journey.ts';
import { innerConcurrency, limiter } from './limit.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
let task: string | undefined;
let paths: string[] | undefined;
let offline = false;
let operation;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--task' && !task) task = args[++i];
  else if (arg === '--paths' && !paths) paths = args[++i]?.split(',');
  else if (arg === '--offline' && !offline) offline = true;
  else if (arg === '--operation' && !operation) operation = args[++i];
  else throw new Error(`Unknown or repeated journey argument: ${arg}`);
}
assert.ok(['B1.01', 'B1.02', 'B6.01', ...Object.keys(credentialTasks), ...readTasks, ...writeTasks].includes(task!), 'Select a supported --task');
assert.equal(operation, /^B[12]\.OP-/.test(task!) ? task!.slice(3) : undefined, 'Operation selection must match the operation task');
assert.ok(paths?.length && new Set(paths).size === paths.length && paths.every(path => ['native', 'artium'].includes(path)), 'Select --paths native,artium');
assert.ok(offline, '--offline is required');

const children = new Map<ChildProcess, Promise<RunResult>>();
const cancellation = new AbortController();
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  if (cancellation.signal.aborted) return;
  cancellation.abort();
  for (const child of children.keys()) signalGroup(child, signal);
});
async function run(executable: string, argv: string[], options: RunOptions = {}): Promise<RunResult> {
  cancellation.signal.throwIfAborted();
  const { stdin, ...spawnOptions } = options;
  const child = spawn(executable, argv, { cwd: root, stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    ...spawnOptions, detached: true });
  if (child.stdin) { child.stdin.on('error', () => {}); child.stdin.end(stdin); }
  let stdout = '';
  let stderr = '';
  let failure: Error | undefined;
  child.stdout!.on('data', bytes => { stdout += bytes; });
  child.stderr!.on('data', bytes => { stderr += bytes; });
  const finished = new Promise<RunResult>((resolve, reject) => {
    child.once('error', error => { failure = error; });
    child.once('close', (code, signal) => {
      if (failure) reject(failure);
      else if (signal) reject(new Error(`Journey child terminated: ${signal}`));
      else resolve({ code, stdout, stderr });
    });
  }).finally(() => {
    children.delete(child);
  });
  children.set(child, finished);
  const result = await finished;
  cancellation.signal.throwIfAborted();
  return result;
}

interface PackMetadata {
  filename: string; version: string; integrity: string; pins: Record<string, string>; sha256: string;
}
interface PackedPackage extends PackMetadata {
  bytes: Buffer; entry: string;
}
const packCache = join(root, 'node_modules', '.cache', 'technitium-axi-pack');
const sha256Of = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
async function captureSource() {
  const digest = createHash('sha256').update(`${process.version}\0`);
  const files: { path: string; mode: number; bytes: Buffer }[] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const name of (await readdir(join(root, directory))).sort()) {
      const path = join(directory, name);
      if (['.git', 'node_modules', 'dist'].includes(path) || name.endsWith('.tgz')) continue;
      const status = await lstat(join(root, path));
      assert.ok(!status.isSymbolicLink(), `Symbolic links are unsupported in journey source: ${path}`);
      if (status.isDirectory()) await walk(path);
      else {
        const bytes = await readFile(join(root, path));
        digest.update(`file\0${path}\0${status.mode}\0${bytes.length}\0`).update(bytes);
        files.push({ path, mode: status.mode & 0o7777, bytes });
      }
    }
  };
  await walk('');
  return { digest: digest.digest('hex'), files };
}
async function readPacked(entry: string): Promise<PackedPackage | undefined> {
  try {
    const metadata = JSON.parse(await readFile(join(entry, 'pack.json'), 'utf8')) as PackMetadata;
    const bytes = await readFile(join(entry, metadata.filename));
    assert.equal(sha256Of(bytes), metadata.sha256, `Cached package changed; remove ${packCache}`);
    return { ...metadata, bytes, entry };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
async function renamePacked(staging: string, entry: string): Promise<boolean> {
  try {
    await rename(staging, entry);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EEXIST' || code === 'ENOTEMPTY') return false;
    throw error;
  }
}
async function packOnce(temporary: string, env: NodeJS.ProcessEnv): Promise<PackedPackage> {
  const { digest, files: sourceFiles } = await captureSource();
  const entry = join(packCache, digest);
  const cached = await readPacked(entry);
  if (cached) return cached;
  const snapshot = join(temporary, 'source');
  await mkdir(snapshot);
  for (const { path, mode, bytes } of sourceFiles) {
    const destination = join(snapshot, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
    await chmod(destination, mode);
  }
  await mkdir(packCache, { recursive: true });
  const staging = await mkdtemp(join(packCache, '.staging-'));
  try {
    await symlink(join(root, 'node_modules'), join(snapshot, 'node_modules'), 'dir');
    const packed = await run('npm', ['pack', '--offline', '--json', '--pack-destination', staging], { cwd: snapshot, env });
    assert.equal(packed.code, 0, packed.stderr);
    for (const path of ['command-inventory.json', 'tests/fixtures/read-matrix.json']) {
      const captured = sourceFiles.find(file => file.path === path);
      const regenerated = await readFile(join(snapshot, path));
      assert.ok(captured?.bytes.equals(regenerated), `Generated file is stale: ${path}; run npm run build`);
    }
    const { filename, version, integrity, files } = JSON.parse(packed.stdout.slice(packed.stdout.indexOf('[\n')))[0] as
      Pick<PackMetadata, 'filename' | 'version' | 'integrity'> & { files: { path: string }[] };
    const pins = Object.fromEntries(await Promise.all(files.map(async ({ path }) =>
      [path, sha256Of(await readFile(join(snapshot, path)))])));
    const bytes = await readFile(join(staging, filename));
    const metadata = { filename, version, integrity, pins, sha256: sha256Of(bytes) };
    await writeFile(join(staging, 'pack.json'), JSON.stringify(metadata));
    if (!await renamePacked(staging, entry) && !await readPacked(entry)) {
      await rm(entry, { recursive: true, force: true });
      if (!await renamePacked(staging, entry)) await readPacked(entry);
    }
    for (const name of await readdir(packCache)) {
      if (name !== digest && !name.startsWith('.')) await rm(join(packCache, name), { recursive: true, force: true });
    }
    return { ...metadata, bytes, entry };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
const installManifestName = '.install-manifest.json';
async function treeDigest(rootDir: string): Promise<string | undefined> {
  const entries: string[] = [];
  let unsupported = false;
  const walk = async (relative: string): Promise<void> => {
    const names = (await readdir(join(rootDir, relative))).sort();
    await Promise.all(names.map(async name => {
      if (unsupported || (!relative && name === installManifestName)) return;
      const path = relative ? join(relative, name) : name;
      const full = join(rootDir, path);
      const status = await lstat(full);
      if (status.isSymbolicLink()) entries.push(`link\0${path}\0${await readlink(full)}`);
      else if (status.isDirectory()) await walk(path);
      else if (status.isFile()) entries.push(`file\0${path}\0${status.mode & 0o7777}\0${sha256Of(await readFile(full))}`);
      else unsupported = true;
    }));
  };
  await walk('');
  if (unsupported) return undefined;
  entries.sort();
  const digest = createHash('sha256');
  for (const entry of entries) digest.update(`${entry}\n`);
  return digest.digest('hex');
}
async function verifyPackagePins(prefix: string, pins: Record<string, string>): Promise<boolean> {
  const binary = join(prefix, 'node_modules', '.bin', 'technitium-axi');
  const packageRoot = join(prefix, 'node_modules', '@knowttl', 'technitium-axi');
  try {
    if (await realpath(binary) !== join(packageRoot, 'bin', 'technitium-axi.js')) return false;
    const pinned = await Promise.all(Object.entries(pins).map(async ([file, expected]) => {
      const full = join(packageRoot, file);
      const status = await lstat(full);
      return status.isFile() && sha256Of(await readFile(full)) === expected;
    }));
    return pinned.every(Boolean);
  } catch {
    return false;
  }
}
async function verifyInstalled(prefix: string, pins: Record<string, string>, tarballSha256: string): Promise<boolean> {
  try {
    const manifestPath = join(prefix, installManifestName);
    if (!(await lstat(manifestPath)).isFile()) return false;
    const parsed: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false;
    const manifest = parsed as { tarballSha256?: unknown; treeDigest?: unknown };
    if (manifest.tarballSha256 !== tarballSha256 || typeof manifest.treeDigest !== 'string') return false;
    if (!await verifyPackagePins(prefix, pins)) return false;
    const digest = await treeDigest(prefix);
    return digest !== undefined && digest === manifest.treeDigest;
  } catch {
    return false;
  }
}
async function installOnce(entry: string, filename: string, bytes: Buffer, pins: Record<string, string>, tarballSha256: string, env: NodeJS.ProcessEnv): Promise<string> {
  const destination = join(entry, 'installed');
  if (await verifyInstalled(destination, pins, tarballSha256)) return destination;
  const staging = await mkdtemp(join(packCache, '.install-'));
  try {
    const stagedTarball = join(staging, filename);
    await writeFile(stagedTarball, bytes);
    const installed = await run('npm', ['install', '--prefix', staging, '--offline', '--ignore-scripts', '--no-package-lock', stagedTarball],
      { cwd: staging, env });
    assert.equal(installed.code, 0, installed.stderr);
    await rm(stagedTarball, { force: true });
    assert.ok(await verifyPackagePins(staging, pins), 'Staged journey install failed package pin verification');
    const digest = await treeDigest(staging);
    assert.ok(digest, 'Staged journey install contained unsupported file types');
    await writeFile(join(staging, installManifestName), JSON.stringify({ tarballSha256, treeDigest: digest }));
    if (!await renamePacked(staging, destination) && !await verifyInstalled(destination, pins, tarballSha256)) {
      await rm(destination, { recursive: true, force: true });
      if (!await renamePacked(staging, destination)) assert.ok(await verifyInstalled(destination, pins, tarballSha256));
    }
    return destination;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
async function installTo(entry: string, filename: string, bytes: Buffer, pins: Record<string, string>, tarballSha256: string, temporary: string, env: NodeJS.ProcessEnv): Promise<string> {
  const prefix = join(temporary, 'installed');
  try {
    const cachedPrefix = await installOnce(entry, filename, bytes, pins, tarballSha256, env);
    await cp(cachedPrefix, prefix, { recursive: true, verbatimSymlinks: true });
    if (await verifyInstalled(prefix, pins, tarballSha256)) {
      await rm(join(prefix, installManifestName), { force: true });
      return prefix;
    }
  } catch (error) {
    if (cancellation.signal.aborted) throw error;
  }
  await rm(prefix, { recursive: true, force: true });
  const tarball = join(temporary, filename);
  await writeFile(tarball, bytes);
  const installed = await run('npm', ['install', '--prefix', prefix, '--offline', '--ignore-scripts', '--no-package-lock', tarball],
    { cwd: temporary, env });
  assert.equal(installed.code, 0, installed.stderr);
  assert.ok(await verifyPackagePins(prefix, pins), 'Fallback journey install failed package pin verification');
  return prefix;
}

const selectedNpm = process.env.npm_execpath;
assert.ok(selectedNpm, 'Start journeys through npm, for example: npm run check:journey -- --task B1.01 --paths native --offline');
const interfaces = (await readFile('/proc/net/dev', 'utf8')).split('\n').slice(2).filter(line => line.includes(':')).map(line => line.split(':')[0]!.trim());
assert.deepEqual(interfaces, ['lo'], 'Run journeys in a loopback-only network namespace through npm run check:journey');
const temporary = await mkdtemp(join(tmpdir(), 'technitium-journey-'));
let vendors;
const checks = [];
const identityTask = Object.hasOwn(credentialTasks, task!);
const readTask = readTasks.includes(task!);
const writeTask = writeTasks.includes(task!);
const closureTask = task === 'B6.01';
assert.ok(!(writeTask || closureTask) || !paths.includes('artium'), 'Hosted write admission is a separate release-candidate check; this journey proves the native path only');
let expected = (paths.includes('native') ? (writeTask ? 1 : readTask ? (task === 'B2.05' ? monitorTasks.length : task === 'B2.01' ? 2 : 1) : identityTask ? credentialTasks[task!]!.length : task === 'B1.02' ? 7 : 5) : 0) + (paths.includes('artium') ? (readTask ? 6 : identityTask ? 5 : 4) : 0);
let audit;
try {
  const home = join(temporary, 'home');
  await mkdir(home, { mode: 0o700 });
  const bin = join(temporary, 'bin');
  await mkdir(bin);
  await symlink(process.execPath, join(bin, 'node'));
  await symlink(selectedNpm, join(bin, 'npm'));
  const env = { PATH: [bin, '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin'].join(delimiter),
    HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state'),
    APPDATA: join(home, 'config'), LOCALAPPDATA: join(home, 'state'),
    TMPDIR: temporary, NODE_COMPILE_CACHE: join(temporary, 'compile-cache'),
    npm_config_cache: join(temporary, 'cache'), npm_config_offline: 'true',
    npm_config_audit: 'false', npm_config_fund: 'false' };
  // Use the prepared npm cache only during offline installation;
  // never expose the caller's home to the tool.
  const cache = process.env.npm_config_cache ?? join(homedir(), '.npm');
  const installEnvironment = { ...env, npm_config_cache: cache };
  if (closureTask) {
    const generated = await run('npm', ['run', 'check:generated'], { env: installEnvironment });
    assert.equal(generated.code, 0, generated.stdout + generated.stderr);
  }
  const { filename, version, integrity, pins: packagePins, sha256, bytes, entry: packEntry } = await packOnce(temporary, installEnvironment);
  const prefix = await installTo(packEntry, filename, bytes, packagePins, sha256, temporary, installEnvironment);
  const executable = join(prefix, 'node_modules', '.bin', 'technitium-axi');
  const packageRoot = join(prefix, 'node_modules', '@knowttl', 'technitium-axi');
  assert.equal(await realpath(executable), join(packageRoot, 'bin', 'technitium-axi.js'));
  const setup = JSON.parse(await readFile(new URL('../tests/fixtures/setup.json', import.meta.url), 'utf8'));
  const invoke = (argv: string[]) => run(executable, argv, { cwd: home, env });
  if (closureTask) {
    const result = await closureJourney({ temporary, env, run, executable, packageRoot, packagePins });
    checks.push(...result.checks);
    expected = result.expected;
    audit = result.audit;
  }
  if (task === 'B1.02' || identityTask || readTask || writeTask) {
    vendors = await fakeVendors(temporary);
    await vendors.check();
  }
  if (paths.includes('native') && identityTask) {
    checks.push(...await credentialJourney({ task: task!, temporary, env, run, executable, vendors: vendors! }));
  }
  if (paths.includes('native') && readTask) {
    checks.push(...await readJourney({ task: task!, temporary, env, run, executable, vendors: vendors! }));
  }
  if (paths.includes('native') && writeTask) checks.push(...await writeJourney({ task: task!, temporary, env, run, executable, vendors: vendors! }));
  if (paths.includes('native') && !identityTask && !readTask && !writeTask && !closureTask) {
    for (const flag of ['--version', '-v', '-V']) {
      const result = await invoke([flag]);
      assert.deepEqual(result, { code: 0, stdout: `${setup.response.version}\n`, stderr: '' });
    }
    checks.push('native:installed-version');
    const help = await invoke(['--help']);
    assert.equal(help.code, 0, help.stderr);
    assert.deepEqual((decode(help.stdout) as unknown as DiscoveryOutput).commands.map(command => command.command), setup.response.commands);
    checks.push('native:offline-help');
    const schema = await invoke(['schema', '--json']);
    assert.equal(schema.code, 0, schema.stderr);
    const profileSchema = JSON.parse(schema.stdout);
    const ajv = new Ajv({ strict: true });
    ajv.addKeyword({ keyword: 'x-secret', schemaType: 'boolean' });
    const validate = ajv.compile(profileSchema);
    assert.equal(validate(setup.seed.profile), true, JSON.stringify(validate.errors));
    for (const invalid of [
      { ...setup.seed.profile, token: 'inline-canary' },
      { ...setup.seed.profile, unexpected: true },
      { ...setup.seed.profile, origin: 'https://example.test/path' },
      { ...setup.seed.profile, token: { env: 'INVALID-NAME' } },
      { ...setup.seed.profile, token: { env: 'TOKEN', file: '/tmp/token' } },
      { ...setup.seed.profile, writes: { allowWrites: true, operations: ['*'] } },
    ]) assert.equal(validate(invalid), false);
    assert.equal(profileSchema.properties.token['x-secret'], setup.expected.secretAnnotation);
    assert.deepEqual(profileSchema, JSON.parse(await readFile(join(packageRoot, 'axi-credential.schema.json'), 'utf8')));
    checks.push('native:credential-contract');
    const inventory = await invoke(['inventory', '--json']);
    assert.equal(inventory.code, 0, inventory.stderr);
    const contract = JSON.parse(inventory.stdout);
    assert.deepEqual(contract, JSON.parse(await readFile(join(packageRoot, 'command-inventory.json'), 'utf8')));
    assert.deepEqual(contract.commands.map((command: { command: string }) => command.command), setup.response.commands);
    const discoveryLimit = limiter(innerConcurrency());
    let discoveryFailed = false;
    const discoveryResults = await Promise.allSettled(contract.commands.map((command: { command: string }) => discoveryLimit(async () => {
      if (discoveryFailed) return;
      try {
        const result = await invoke([command.command, '--help']);
        assert.equal(result.code, 0, result.stderr);
        assert.equal((decode(result.stdout) as unknown as DiscoveryOutput).command, command.command);
      } catch (error) {
        discoveryFailed = true;
        throw error;
      }
    })));
    for (const result of discoveryResults) if (result.status === 'rejected') throw result.reason;
    checks.push('native:inventory-discovery');
    for (const argv of [['--bogus'], ['schema', '--bogus'], ['bogus'], ['schema', 'extra'], ['--token=inline-canary']]) {
      const result = await invoke(argv);
      assert.equal(result.code, setup.expected.unknownFlagExit);
      assert.equal((decode(result.stdout) as unknown as DiscoveryOutput).error.code, 'USAGE');
      assert.ok(!`${result.stdout}${result.stderr}`.includes('inline-canary'));
    }
    for (const argv of [['zone', 'list', '--bogus', '1'], ['zone', 'list', '--bogus']]) {
      const stray = (decode((await invoke(argv)).stdout) as unknown as DiscoveryOutput);
      assert.equal(stray.error.code, 'USAGE');
      assert.match(stray.help.join(' '), /--zones-per-page/, 'An unknown flag lists the selected command flags');
    }
    checks.push('native:usage-errors');
    if (task === 'B1.02') {
      const egress = await run(process.execPath, ['-e', "const socket = require('node:net').connect(443, '192.0.2.1');"
        + "socket.setTimeout(5000, () => socket.destroy(new Error('timeout')));"
        + "socket.once('connect', () => { process.stdout.write('connected'); socket.destroy(); });"
        + "socket.once('error', error => process.stdout.write(error.code ?? error.message));"], { env });
      assert.deepEqual(egress, { code: 0, stdout: 'ENETUNREACH', stderr: '' }, 'A descendant outbound connection must fail with ENETUNREACH');
      checks.push('native:two-https-boundaries', 'native:kernel-egress-denied');
      const result = await invoke(['inventory']);
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual((decode(result.stdout) as unknown as DiscoveryOutput).commands.map(command => command.command), setup.response.commands);
      assert.equal(vendors!.traces.length, 2, 'Discovery must not contact vendor endpoints');
    }
  }
  if (paths.includes('artium')) {
    const { artiumJourney } = await import('./artium-journey.ts');
    checks.push(...await artiumJourney({ temporary, sha256, env, run, packageRoot,
      origins: vendors?.origins, vendors, task: task!, identityTask, readTask, signal: cancellation.signal }));
  }
  if (vendors && !identityTask && !readTask && !writeTask) assert.equal(vendors.traces.length, 2, 'Discovery must not contact either fake vendor');
  cancellation.signal.throwIfAborted();
  assert.ok(checks.length > 0, 'Zero assertions executed');
  assert.equal(checks.length, expected, 'Selected journey did not execute every expected case');
  console.log(JSON.stringify({ task, paths, expected, actual: checks.length, failed: 0,
    pending: 0, skipped: 0,
    ...(audit ? { audit } : {}),
    platformEvidence: { linux: 'native', windows: identityTask ? 'PENDING - native Windows verification deferred' : 'not selected' }, package: { version, sha256, integrity }, checks }));
} catch (error) {
  console.log(JSON.stringify({ task, paths, expected, actual: checks.length, failed: 1,
    pending: Math.max(0, expected - checks.length - 1), skipped: 0, error: (error as Error).message,
    diagnostics: { load1: loadavg()[0], requests: vendors?.traces.map(({ elapsedMs, method, path, identity }) => ({ elapsedMs, method, path, identity })) ?? [] } }));
  process.exitCode = 1;
} finally {
  if (children.size) {
    cancellation.abort();
    for (const child of children.keys()) signalGroup(child, 'SIGKILL');
    await Promise.allSettled(children.values());
  }
  await vendors?.close();
  await rm(temporary, { recursive: true, force: true });
}
