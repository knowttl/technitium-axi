import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> };
const specs = Object.entries(manifest.dependencies).map(([name, version]) => `${name}@${version}`);
const prefix = await mkdtemp(join(tmpdir(), 'technitium-axi-cache-'));
try {
  await execute('npm', ['install', '--prefer-offline', '--ignore-scripts', '--no-package-lock', '--dry-run', '--prefix', prefix, ...specs], {
    env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}` }
  });
} finally { await rm(prefix, { recursive: true, force: true }); }
