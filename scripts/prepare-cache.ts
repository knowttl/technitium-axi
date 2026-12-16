import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callerToolchainPath } from './toolchain.ts';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> };
const specs = Object.entries(manifest.dependencies).map(([name, version]) => `${name}@${version}`);
const prefix = await mkdtemp(join(tmpdir(), 'technitium-axi-cache-'));
try {
  await execute('npm', ['install', '--prefer-offline', '--ignore-scripts', '--no-package-lock', '--dry-run', '--prefix', prefix, ...specs], {
    env: { ...process.env, PATH: callerToolchainPath() }
  });
} finally { await rm(prefix, { recursive: true, force: true }); }
