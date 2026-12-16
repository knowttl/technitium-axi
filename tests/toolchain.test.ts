import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { callerToolchainPath, toolchainPath } from '../scripts/toolchain.ts';

const execute = promisify(execFile);

const forwardingShim = 'self=$(cd "${0%/*}" && pwd)\nrest=\nIFS=:\nfor entry in $PATH; do [ "$entry" = "$self" ] || rest="${rest:+$rest:}$entry"; done\nunset IFS\nPATH=$rest\nexec npm "$@"';

async function directoryWith(parent: string, name: string, files: Record<string, string>): Promise<string> {
  const directory = join(parent, name);
  await mkdir(directory);
  for (const [file, body] of Object.entries(files)) {
    await writeFile(join(directory, file), `#!/bin/sh\n${body}\n`);
    await chmod(join(directory, file), 0o755);
  }
  return directory;
}

test('npm resolves from the caller PATH when it is not beside node', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-toolchain-'));
  try {
    const nodeDirectory = await directoryWith(temporary, 'node-only', { node: 'echo node' });
    const npmDirectory = await directoryWith(temporary, 'npm-only', { npm: 'echo 11.9.0' });
    const systemDirectory = await directoryWith(temporary, 'system', { npm: 'echo 9.2.0' });
    const callerPath = [nodeDirectory, npmDirectory].join(delimiter);
    const path = toolchainPath(callerPath, join(nodeDirectory, 'node'), [systemDirectory]);
    const { stdout } = await execute('/bin/sh', ['-c', 'npm'], { env: { PATH: path } });
    assert.equal(stdout.trim(), '11.9.0');
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('a controlled directory leads, then the running node directory and the fallbacks', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-toolchain-'));
  try {
    const nodeDirectory = await directoryWith(temporary, 'node', { node: 'echo node', npm: 'echo beside-node' });
    const npmDirectory = await directoryWith(temporary, 'npm', { npm: 'echo elsewhere' });
    const path = toolchainPath(npmDirectory, join(nodeDirectory, 'node'), ['/usr/bin']);
    const [controlled, ...rest] = path.split(delimiter);
    assert.deepEqual(rest, [nodeDirectory, '/usr/bin']);
    assert.ok(controlled);
    assert.deepEqual((await readdir(controlled)).sort(), ['node', 'npm']);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('a caller PATH without npm links only node in the controlled directory', async () => {
  const [controlled, ...rest] = toolchainPath('', process.execPath, ['/usr/bin']).split(delimiter);
  assert.deepEqual(rest, [dirname(process.execPath), '/usr/bin']);
  assert.ok(controlled);
  assert.deepEqual(await readdir(controlled), ['node']);
});

test('the caller PATH is kept after the toolchain directories', () => {
  assert.deepEqual(callerToolchainPath('/opt/tools:/usr/bin').split(delimiter).slice(1), [dirname(process.execPath), '/opt/tools', '/usr/bin']);
});

test('caller npm wins over an older npm in the node directory', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-toolchain-'));
  try {
    const nodeDirectory = await directoryWith(temporary, 'node', { node: 'echo node', npm: 'echo 9.2.0' });
    const npmDirectory = await directoryWith(temporary, 'npm', { npm: 'echo 11.9.0' });
    const path = toolchainPath([npmDirectory, nodeDirectory].join(delimiter), join(nodeDirectory, 'node'), []);
    const { stdout } = await execute('/bin/sh', ['-c', 'npm'], { env: { PATH: path } });
    assert.equal(stdout.trim(), '11.9.0');
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('no script or test prepends the node directory to PATH outside the toolchain helper', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const offenders: string[] = [];
  for (const directory of ['scripts', 'tests']) {
    for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts') || ['toolchain.ts', 'toolchain.test.ts'].includes(entry.name)) continue;
      const source = await readFile(join(root, directory, entry.name), 'utf8');
      if (/dirname\(process\.execPath\)/.test(source)) offenders.push(`${directory}/${entry.name}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('the selected node and npm win over competing executables in each other directory', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-toolchain-'));
  try {
    const pinnedDirectory = await directoryWith(temporary, 'pinned', { node: 'echo 24.14.0' });
    const npmDirectory = await directoryWith(temporary, 'npm', { node: 'echo 18.0.0', npm: 'echo "11.9.0 on $(node)"' });
    const path = toolchainPath([pinnedDirectory, npmDirectory].join(delimiter), join(pinnedDirectory, 'node'), []);
    const run = async (command: string) => (await execute('/bin/sh', ['-c', command], { env: { PATH: path } })).stdout.trim();
    assert.equal(await run('node'), '24.14.0');
    assert.equal(await run('npm'), '11.9.0 on 24.14.0');
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('a relative npm directory on the caller PATH still works when npm runs from another directory', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-toolchain-'));
  const originalDirectory = process.cwd();
  try {
    await directoryWith(temporary, 'bin', { npm: 'echo 11.9.0' });
    await mkdir(join(temporary, 'elsewhere'));
    process.chdir(temporary);
    const path = toolchainPath('bin', process.execPath, []);
    process.chdir(originalDirectory);
    const { stdout } = await execute('/bin/sh', ['-c', 'npm'], { env: { PATH: path }, cwd: join(temporary, 'elsewhere') });
    assert.equal(stdout.trim(), '11.9.0');
  } finally {
    process.chdir(originalDirectory);
    await rm(temporary, { recursive: true, force: true });
  }
});

test('a PATH-forwarding npm shim on the caller PATH does not re-enter the controlled npm wrapper', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-toolchain-'));
  try {
    const pinnedDirectory = await directoryWith(temporary, 'pinned', { node: 'echo 24.14.0' });
    const shimDirectory = await directoryWith(temporary, 'shim', {
      npm: forwardingShim,
    });
    const npmDirectory = await directoryWith(temporary, 'npm', { node: 'echo 18.0.0', npm: 'echo "11.9.0 on $(node)"' });
    const callerPath = [shimDirectory, pinnedDirectory, npmDirectory].join(delimiter);
    const path = toolchainPath(callerPath, join(pinnedDirectory, 'node'), callerPath.split(delimiter));
    const { stdout } = await execute('/bin/sh', ['-c', 'npm'], { env: { PATH: path }, timeout: 10000, killSignal: 'SIGKILL' });
    assert.equal(stdout.trim(), '11.9.0 on 24.14.0');
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

const nestingNpm = 'if [ "$1" = nested ]; then echo "selected-npm on $(node)"; else npm nested; fi';

test('nested npm invocations resolve to the selected npm and not a competing npm beside node', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-toolchain-'));
  try {
    const pinnedDirectory = await directoryWith(temporary, 'pinned', { node: 'echo 24.14.0', npm: 'echo competing-npm' });
    const npmDirectory = await directoryWith(temporary, 'npm', { npm: nestingNpm });
    const callerPath = [npmDirectory, pinnedDirectory].join(delimiter);
    const path = toolchainPath(callerPath, join(pinnedDirectory, 'node'), callerPath.split(delimiter));
    const { stdout } = await execute('/bin/sh', ['-c', 'npm'], { env: { PATH: path }, timeout: 10000, killSignal: 'SIGKILL' });
    assert.equal(stdout.trim(), 'selected-npm on 24.14.0');
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('nested npm invocations behind a PATH-forwarding npm shim reach the forwarded npm and not a competing npm beside node', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-toolchain-'));
  try {
    const pinnedDirectory = await directoryWith(temporary, 'pinned', { node: 'echo 24.14.0', npm: 'echo competing-npm' });
    const shimDirectory = await directoryWith(temporary, 'shim', { npm: forwardingShim });
    const npmDirectory = await directoryWith(temporary, 'npm', { npm: nestingNpm });
    const callerPath = [shimDirectory, npmDirectory, pinnedDirectory].join(delimiter);
    const path = toolchainPath(callerPath, join(pinnedDirectory, 'node'), callerPath.split(delimiter));
    const { stdout } = await execute('/bin/sh', ['-c', 'npm'], { env: { PATH: path }, timeout: 10000, killSignal: 'SIGKILL' });
    assert.equal(stdout.trim(), 'selected-npm on 24.14.0');
  } finally { await rm(temporary, { recursive: true, force: true }); }
});
