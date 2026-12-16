import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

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

// Node and npm can live in different directories (a Nix node beside a separate npm), and the node directory can hold an older npm.
// The npm the caller resolves therefore comes first, then the running node's directory, then the fallbacks.
export function toolchainPath(callerPath = process.env.PATH ?? '', nodePath = process.execPath, fallbackDirectories = systemDirectories): string {
  const npm = findOnPath('npm', callerPath);
  return [...new Set([...(npm ? [dirname(npm)] : []), dirname(nodePath), ...fallbackDirectories])].join(delimiter);
}

export function callerToolchainPath(callerPath = process.env.PATH ?? ''): string {
  return toolchainPath(callerPath, process.execPath, callerPath.split(delimiter).filter(Boolean));
}
