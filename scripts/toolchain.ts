import { accessSync, chmodSync, constants, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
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

const controlledDirectories = new Map<string, string>();

function removeControlledDirectories(): void {
  for (const directory of controlledDirectories.values()) rmSync(directory, { recursive: true, force: true });
}

// A directory holding only the selected node and npm, so no other executable in their original directories can shadow either one.
function controlledBin(npm: string | undefined, nodePath: string): string {
  const key = `${npm ?? ''}\0${nodePath}`;
  const existing = controlledDirectories.get(key);
  if (existing) return existing;
  if (controlledDirectories.size === 0) process.once('exit', removeControlledDirectories);
  const directory = mkdtempSync(join(tmpdir(), 'technitium-toolchain-bin-'));
  symlinkSync(nodePath, join(directory, 'node'));
  if (npm) {
    const wrapper = join(directory, 'npm');
    writeFileSync(wrapper, `#!/bin/sh\nexec '${npm.replaceAll("'", "'\\''")}' "$@"\n`);
    chmodSync(wrapper, 0o755);
  }
  controlledDirectories.set(key, directory);
  return directory;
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
