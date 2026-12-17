import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, watch } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { fakeVendors } from '../scripts/vendor-fixture.ts';
import { callerToolchainPath } from '../scripts/toolchain.ts';

test('HTTPS fixture remains valid across a backward clock adjustment (issue #57)', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-certificate-'));
  const verificationTime = Math.floor(Date.now() / 1000) - 5;
  let vendors;
  try {
    vendors = await fakeVendors(temporary);
    const result = spawnSync('openssl', ['verify', '-attime', String(verificationTime),
      '-CAfile', vendors.caFile, vendors.caFile], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    await vendors?.close();
    await rm(temporary, { recursive: true, force: true });
  }
});

const runner = fileURLToPath(new URL('../scripts/journey.ts', import.meta.url));
const isolated = process.platform === 'linux' && readFileSync('/proc/net/dev', 'utf8').trim().split('\n').slice(2)
  .map(line => line.split(':')[0]!.trim()).join() === 'lo';
const namespaced = !isolated && 'runs below through scripts/netns.ts in a loopback-only network namespace';
const cleanupTest = 'removes the installation root when a selected host path is unavailable';
const cancellationTest = 'cancellation removes active journey roots and exits';

test('journey runner tests pass in a loopback-only network namespace', { skip: isolated }, t => {
  const env = { ...process.env };
  env.PATH = callerToolchainPath(env.PATH);
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/netns.ts', import.meta.url)),
    'node', '--test', '--test-reporter=tap', fileURLToPath(import.meta.url)], { encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const skipped = /^netns: skipped .*$/m.exec(result.stderr)?.[0];
  if (skipped) return t.skip(skipped);
  for (const name of [cleanupTest, cancellationTest]) {
    assert.match(result.stdout, new RegExp(`^ok \\d+ - ${name}$`, 'm'));
  }
});
function start(args: string[], env = process.env) {
  const child = spawn(process.execPath, [runner, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', bytes => { stdout += bytes; });
  child.stderr.on('data', bytes => { stderr += bytes; });
  const finished = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  return { child, finished };
}

for (const args of [
  ['--task', 'unknown', '--paths', 'native', '--offline'],
  ['--task', 'B1.01', '--paths', 'missing', '--offline'],
  ['--task', 'B1.01', '--paths', 'native'],
  ['--task', 'B1.01', '--paths', 'native', '--offline', '--unknown'],
]) test(`rejects unsupported journey selection ${args.join(' ')}`, async () => {
  const result = await start(args).finished;
  assert.notEqual(result.code, 0);
  assert.equal(result.stdout, '');
});

test(cleanupTest, { skip: namespaced }, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-failure-'));
  try {
    const result = await start(['--task', 'B1.01', '--paths', 'artium', '--offline'],
      { ...process.env, TMPDIR: temporary, ARTIUM_FIXTURE_ROOT: '', ARTIUM_FIXTURE_MANIFEST: '' }).finished;
    assert.notEqual(result.code, 0);
    const report = JSON.parse(result.stdout.trim());
    assert.equal(report.failed, 1);
    assert.equal(report.actual, 0);
    assert.match(report.error, /Set ARTIUM_FIXTURE_ROOT and ARTIUM_FIXTURE_MANIFEST/);
    assert.deepEqual(await readdir(temporary), []);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test(cancellationTest, { timeout: 30000, skip: namespaced }, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-cancellation-'));
  const controller = new AbortController();
  const events = watch(temporary, { signal: controller.signal });
  const run = start(['--task', 'B1.02', '--paths', 'native', '--offline'],
    { ...process.env, TMPDIR: temporary });
  try {
    const rootCreated = async () => {
      for await (const event of events) {
        if (event.filename?.startsWith('technitium-journey-')) return;
      }
    };
    const exited = await Promise.race([rootCreated(), run.finished]);
    assert.ok(!exited, `journey exited before creating its temporary root:\n${exited?.stderr}`);
    run.child.kill('SIGTERM');
    const result = await run.finished;
    assert.notEqual(result.code, 0);
    assert.deepEqual(await readdir(temporary), []);
  } finally {
    controller.abort();
    run.child.kill('SIGKILL');
    await run.finished;
    await rm(temporary, { recursive: true, force: true });
  }
});
