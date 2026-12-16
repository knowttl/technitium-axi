import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { toolchainPath } from '../scripts/toolchain.ts';

const execute = promisify(execFile);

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

test('the running node directory stays first and fallbacks stay last', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-toolchain-'));
  try {
    const nodeDirectory = await directoryWith(temporary, 'node', { node: 'echo node', npm: 'echo beside-node' });
    const npmDirectory = await directoryWith(temporary, 'npm', { npm: 'echo elsewhere' });
    const path = toolchainPath(npmDirectory, join(nodeDirectory, 'node'), ['/usr/bin']);
    assert.deepEqual(path.split(delimiter), [nodeDirectory, npmDirectory, '/usr/bin']);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('a caller PATH without npm leaves only node and fallback directories', () => {
  assert.deepEqual(toolchainPath('', '/opt/node/bin/node', ['/usr/bin']).split(delimiter), ['/opt/node/bin', '/usr/bin']);
});
