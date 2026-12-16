import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { credentialRace } from '../scripts/credential-race.ts';
import { interruptSource } from '../scripts/interrupt-library.ts';
import type { Run } from '../scripts/journey-types.ts';
import { PrivateFiles } from '../dist/private-file.js';

const execute = promisify(execFile);

test('protected results larger than the input cap can be overwritten', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-private-'));
  try {
    const files = new PrivateFiles();
    const path = join(temporary, 'backup.zip');
    const bytes = Buffer.alloc(20 * 1024 * 1024, 42);
    await files.write(path, bytes);
    await files.write(path, 'replacement');
    assert.equal(await readFile(path, 'utf8'), 'replacement');
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('rejected destinations preserve existing directory access and target data', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-private-'));
  try {
    await chmod(temporary, 0o755);
    const path = join(temporary, 'original');
    const link = join(temporary, 'result');
    await writeFile(path, 'original', { mode: 0o600 });
    await symlink(path, link);
    await assert.rejects(new PrivateFiles().write(link, 'replacement'), { code: 'CONFIG_INSECURE' });
    assert.equal(await readFile(path, 'utf8'), 'original');
    assert.equal((await stat(temporary)).mode & 0o777, 0o755);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('relative paths are refused as relative, not as insecure files', async () => {
  const files = new PrivateFiles();
  for (const action of [files.read('relative.json'), files.write('relative.json', 'x'), files.create('relative.json', 'x')]) {
    await assert.rejects(action, { code: 'CONFIG_INSECURE', message: 'Path must be absolute: relative.json', hint: 'Use an absolute path' });
  }
});

test('journal directory refusals name the directory and mode 700', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-private-'));
  try {
    await chmod(temporary, 0o755);
    await assert.rejects(new PrivateFiles().create(join(temporary, 'entry.json'), 'x'), { code: 'CONFIG_INSECURE', hint: `Use an owned directory and chmod 700 ${temporary}` });
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

for (const secret of [false, true]) {
  test(`Windows refuses existing files with secret=${secret}`, async () => {
    const temporary = await mkdtemp(join(tmpdir(), 'technitium-private-'));
    try {
      const path = join(temporary, 'private.json');
      await writeFile(path, 'SYNTHETIC-private', { mode: 0o600 });
      await assert.rejects(new PrivateFiles('win32').read(path, secret), {
        code: 'CONFIG_INSECURE', message: 'Windows file ownership and ACL verification is PENDING',
      });
    } finally { await rm(temporary, { recursive: true, force: true }); }
  });
}

test('Windows refuses file writes before creating directories or replacing data', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-private-'));
  try {
    const files = new PrivateFiles('win32');
    const path = join(temporary, 'existing.json');
    await writeFile(path, 'original', { mode: 0o600 });
    await assert.rejects(files.write(path, 'replacement'), { code: 'CONFIG_INSECURE' });
    await assert.rejects(files.write(join(temporary, 'new', 'result.json'), 'result'), { code: 'CONFIG_INSECURE' });
    assert.equal(await readFile(path, 'utf8'), 'original');
    assert.deepEqual(await readdir(temporary), ['existing.json']);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('Windows environment-only profiles work when the default config is absent', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-private-'));
  try {
    const cli = new URL('../dist/cli.js', import.meta.url).href;
    const result = await execute(process.execPath, ['--input-type=module', '-e',
      `Object.defineProperty(process, 'platform', { value: 'win32' });
       const { main } = await import(${JSON.stringify(cli)});
       await main(['auth', 'status', '--json']);`], {
      env: { PATH: process.env.PATH, APPDATA: temporary, LOCALAPPDATA: temporary,
        TECHNITIUM_AXI_ORIGIN: 'https://127.0.0.1:9443', TECHNITIUM_AXI_AUTH: 'token',
        TECHNITIUM_AXI_TOKEN_KIND: 'api', TECHNITIUM_AXI_TOKEN: 'SYNTHETIC-env-canary' },
    });
    assert.deepEqual(JSON.parse(result.stdout), { profile: 'env', source: 'environment',
      origin: 'https://127.0.0.1:9443', tokenKind: 'api', tokenSource: { env: 'TECHNITIUM_AXI_TOKEN' } });
    assert.equal(result.stderr, '');
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('interrupt library fires only for a create of the staging file under a .tmp TMPDIR', async () => {
  const root = await mkdtemp(join(tmpdir(), 'technitium-interrupt-'));
  try {
    const area = join(root, 'work.tmp');
    await mkdir(area);
    const source = join(root, 'interrupt.c');
    const library = join(root, 'interrupt.so');
    await writeFile(source, interruptSource);
    await execute('cc', ['-shared', '-fPIC', '-o', library, source, '-ldl']);
    const target = join(area, 'config.json');
    await writeFile(target, 'data');
    const env = { ...process.env, LD_PRELOAD: library, INTERRUPT_AT: 'create', INTERRUPT_TARGET: target, TMPDIR: area };
    const code = async (script: string) => {
      try { await execute(process.execPath, ['-e', script], { env }); return 0; } catch (error) { return (error as { code: number }).code; }
    };
    assert.equal(await code(`require('node:fs').readFileSync(${JSON.stringify(target)})`), 0);
    assert.equal(await code(`require('node:fs').writeFileSync(${JSON.stringify(join(area, 'other.tmp'))}, 'x')`), 0);
    assert.equal(await code(`require('node:fs').writeFileSync(${JSON.stringify(`${target}.abc.tmp`)}, 'x')`), 86);
  } finally { await rm(root, { recursive: true, force: true }); }
});

const raceEnvironment = { ...process.env, PATH: '/usr/bin:/bin' };
const raceRun: Run = (executable, argv, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(executable, argv, { ...options, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.once('error', reject);
  child.once('close', code => resolve({ code, stdout: '', stderr }));
});

test('credential race library names why it cannot use its socket', async () => {
  const root = await mkdtemp(join(tmpdir(), 'technitium-race-'));
  try {
    await using race = await credentialRace(root, raceRun, raceEnvironment);
    const staged = join(root, 'staged');
    await writeFile(staged, '{}');
    const login = [process.execPath, '-e', `require('node:fs').renameSync(${JSON.stringify(staged)}, ${JSON.stringify(join(root, 'credentials.json'))})`];
    const lock = ['flock', staged, 'true'];
    const long = `/tmp/${'x'.repeat(103)}`;
    const missing = join(dirname(race.socket), 'missing.sock');
    for (const [socket, reason] of [[long, 'path is 108 bytes, the limit is 107'], [missing, 'No such file or directory']] as const) {
      for (const [boundary, [executable, ...argv]] of [['rename', login], ['flock', lock]] as const) {
        await rm(join(root, 'credential-race.errors'), { force: true });
        const message = `credential-race: cannot use socket ${socket}: ${reason}`;
        await assert.rejects(race.explain((async () => {
          const result = await raceRun(executable!, argv, { env: { ...raceEnvironment, ...race.environment(boundary), CREDENTIAL_RACE_SOCKET: socket } });
          assert.deepEqual(result, { code: 87, stdout: '', stderr: `${message}\n` });
          JSON.parse(result.stdout);
        })()), { message });
      }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('concurrent credential races use separate private sockets and remove them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'technitium-race-'));
  const directories: string[] = [];
  try {
    const deep = join(root, 'd'.repeat(120));
    await mkdir(deep);
    await Promise.all([root, deep].map(async directory => {
      await using race = await credentialRace(directory, raceRun, raceEnvironment);
      await using server = createServer();
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(race.socket, resolve));
      directories.push(dirname(race.socket));
      assert.equal((await stat(dirname(race.socket))).mode & 0o777, 0o700);
      const connected = new Promise<void>(resolve => server.once('connection', socket => { socket.end(); resolve(); }));
      const result = await raceRun('flock', [directory, 'true'], { env: { ...raceEnvironment, ...race.environment('flock') } });
      assert.deepEqual(result, { code: 0, stdout: '', stderr: '' });
      await connected;
    }));
    assert.equal(new Set(directories).size, 2);
    for (const directory of directories) await assert.rejects(access(directory), { code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); }
});
