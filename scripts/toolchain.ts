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

// Node and npm can live in different directories (a Nix node beside a separate npm), so the child PATH carries the caller's npm directory instead of assuming the node directory has one.
export function toolchainPath(callerPath = process.env.PATH ?? '', nodePath = process.execPath, fallbackDirectories = systemDirectories): string {
  const npm = findOnPath('npm', callerPath);
  return [...new Set([dirname(nodePath), ...(npm ? [dirname(npm)] : []), ...fallbackDirectories])].join(delimiter);
}
