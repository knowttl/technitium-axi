import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

const systemDirectories = ['/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin'];

function findAllOnPath(name: string, searchPath: string): string[] {
  const found: string[] = [];
  for (const directory of searchPath.split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      found.push(candidate);
    } catch { /* not here */ }
  }
  return found;
}

const controlledRoots = new Map<string, string>();

function removeControlledRoots(): void {
  for (const directory of controlledRoots.values()) rmSync(directory, { recursive: true, force: true });
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

// The wrapper stays on PATH so nested npm invocations still reach the selected npm.
// A PATH-forwarding shim strips its own directory before it execs npm, so the wrapper runs the first npm of the caller chain whose directory is still on PATH, which skips the shim instead of re-entering it.
function npmWrapperScript(bin: string, chain: readonly string[]): string {
  const directories = chain.map(npm => shellQuote(dirname(npm)));
  return [
    '#!/bin/sh',
    'set -f',
    'has() { case ":$PATH:" in *":$1:"*) return 0 ;; esac; return 1; }',
    `if [ "$TECHNITIUM_NPM_WRAPPER" != ${shellQuote(bin)} ]; then`,
    `  TECHNITIUM_NPM_WRAPPER=${shellQuote(bin)}`,
    '  export TECHNITIUM_NPM_WRAPPER',
    ...directories.map(directory => `  has ${directory} || PATH="\${PATH:+$PATH:}"${directory}`),
    '  export PATH',
    'fi',
    ...chain.map((npm, index) => `has ${directories[index]} && exec ${shellQuote(npm)} "$@"`),
    "echo 'npm: no usable npm remains on PATH' >&2",
    'exit 127',
    '',
  ].join('\n');
}

// A directory holding only the selected node and npm, so no other executable in their original directories can shadow either one.
function controlledBin(chain: readonly string[], nodePath: string): string {
  const key = `${chain.join('\0')}\0\0${nodePath}`;
  const existing = controlledRoots.get(key);
  if (existing) return join(existing, 'bin');
  if (controlledRoots.size === 0) process.once('exit', removeControlledRoots);
  const root = mkdtempSync(join(tmpdir(), 'technitium-toolchain-bin-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  symlinkSync(nodePath, join(bin, 'node'));
  if (chain.length > 0) {
    const wrapper = join(bin, 'npm');
    writeFileSync(wrapper, npmWrapperScript(bin, chain));
    chmodSync(wrapper, 0o755);
  }
  controlledRoots.set(key, root);
  return bin;
}

// Node and npm can live in different directories (a Nix node beside a separate npm), and either directory can hold an older copy of the other tool.
// The child PATH therefore leads with a controlled directory linking the caller-resolved npm and the running node, then the fallbacks.
export function toolchainPath(callerPath = process.env.PATH ?? '', nodePath = process.execPath, fallbackDirectories = systemDirectories): string {
  const chain = [...new Set(findAllOnPath('npm', callerPath).map(npm => resolve(npm)))];
  const bin = controlledBin(chain, resolve(nodePath));
  return [...new Set([bin, dirname(nodePath), ...fallbackDirectories])].join(delimiter);
}

export function callerToolchainPath(callerPath = process.env.PATH ?? ''): string {
  return toolchainPath(callerPath, process.execPath, callerPath.split(delimiter).filter(Boolean));
}
