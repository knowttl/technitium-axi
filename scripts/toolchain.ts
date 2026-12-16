import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

const systemDirectories = ['/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin'];

export function findOnPath(name: string, searchPath: string): string | undefined {
  for (const directory of searchPath.split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* not here */ }
  }
  return undefined;
}

const controlledRoots = new Map<string, { bin: string; root: string }>();

function removeControlledRoots(): void {
  for (const { root } of controlledRoots.values()) rmSync(root, { recursive: true, force: true });
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

// The npm wrapper drops its own directory from PATH before exec, so an npm shim that forwards PATH cannot re-enter the wrapper, and it restores the pinned node through a directory that holds only node.
function npmWrapperScript(npm: string, bin: string, nodeBin: string): string {
  return [
    '#!/bin/sh',
    'set -f',
    'rest=',
    'IFS=:',
    `for entry in $PATH; do [ "$entry" = ${shellQuote(bin)} ] || rest="\${rest:+$rest:}$entry"; done`,
    'unset IFS',
    `PATH=${shellQuote(nodeBin)}\${rest:+:$rest}`,
    'export PATH',
    `exec ${shellQuote(npm)} "$@"`,
    '',
  ].join('\n');
}

// A directory holding only the selected node and npm, so no other executable in their original directories can shadow either one.
function controlledBin(npm: string | undefined, nodePath: string): string {
  const key = `${npm ?? ''}\0${nodePath}`;
  const existing = controlledRoots.get(key);
  if (existing) return existing.bin;
  if (controlledRoots.size === 0) process.once('exit', removeControlledRoots);
  const root = mkdtempSync(join(tmpdir(), 'technitium-toolchain-bin-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  symlinkSync(nodePath, join(bin, 'node'));
  if (npm) {
    const nodeBin = join(root, 'node');
    mkdirSync(nodeBin);
    symlinkSync(nodePath, join(nodeBin, 'node'));
    const wrapper = join(bin, 'npm');
    writeFileSync(wrapper, npmWrapperScript(npm, bin, nodeBin));
    chmodSync(wrapper, 0o755);
  }
  controlledRoots.set(key, { bin, root });
  return bin;
}

// Node and npm can live in different directories (a Nix node beside a separate npm), and either directory can hold an older copy of the other tool.
// The child PATH therefore leads with a controlled directory linking the caller-resolved npm and the running node, then the fallbacks.
export function toolchainPath(callerPath = process.env.PATH ?? '', nodePath = process.execPath, fallbackDirectories = systemDirectories): string {
  const npm = findOnPath('npm', callerPath);
  const bin = controlledBin(npm && resolve(npm), resolve(nodePath));
  return [...new Set([bin, dirname(nodePath), ...fallbackDirectories])].join(delimiter);
}

export function callerToolchainPath(callerPath = process.env.PATH ?? ''): string {
  return toolchainPath(callerPath, process.execPath, callerPath.split(delimiter).filter(Boolean));
}
