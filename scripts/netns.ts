import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '..');
const command = process.argv.slice(2);
assert.ok(command.length > 0, 'usage: node scripts/netns.ts <command> [arguments...]');
const dockerPlatform = 'linux/amd64';
const signals = ['SIGINT', 'SIGTERM'] as const;
type CancellationSignal = (typeof signals)[number];
let cancelled: CancellationSignal | undefined;
let stop: ((signal: CancellationSignal) => void) | undefined;
const cancel = (signal: CancellationSignal) => {
  if (cancelled) return;
  cancelled = signal;
  stop?.(signal);
};

const failureReason = (binary: string, result: { status: number | null; error?: Error | undefined; stderr: string }): string | undefined => {
  if (result.status === 0) return undefined;
  return result.error?.message ?? (result.stderr?.trim().split('\n').at(-1) || `${binary} exited with status ${result.status}`);
};
const failure = (binary: string, args: string[], input?: Buffer): string | undefined =>
  failureReason(binary, spawnSync(binary, args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', input ? 'inherit' : 'pipe'] }));
const signalGroup = (pid: number, signal: CancellationSignal | 0): boolean => {
  try {
    return process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
};
const stopContainer = (id: string, signal: CancellationSignal): void => {
  spawnSync('docker', ['stop', '--signal', signal, id], { stdio: 'ignore' });
  spawnSync('docker', ['rm', '--force', id], { stdio: 'ignore' });
};
const run = async (tier: string, binary: string, args: string[], container?: string): Promise<void> => {
  const child = spawn(binary, args, { stdio: 'inherit', detached: true });
  const pid = child.pid;
  stop = container ? signal => stopContainer(container, signal) : signal => {
    if (pid) signalGroup(pid, signal);
  };
  child.on('error', error => console.error(`netns: ${tier}: ${error.message}`));
  const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>(resolve => {
    child.once('close', (code, signal) => resolve([code, signal]));
  });
  while (cancelled && !container && pid && signalGroup(pid, 0)) await delay(20);
  process.exitCode = signal ? 128 + constants.signals[signal] : code ?? 1;
};
const loopbackOnly = (): boolean => readFileSync('/proc/net/dev', 'utf8').trim().split('\n').slice(2)
  .map(line => line.split(':')[0]!.trim()).join() === 'lo';

const dockerCreate = (image: string, npmCache: string) => {
  const mounts = new Set([root, process.cwd(), npmCache].filter(path => isAbsolute(path) && existsSync(path)));
  const environment = {
    HOME: '/tmp', npm_config_cache: npmCache, PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    ...Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'ALL_PROXY', 'NO_PROXY']
      .flatMap(name => [[name, ''], [name.toLowerCase(), '']])),
  };
  const child = spawn('docker', ['create', '--platform', dockerPlatform, '--rm', '--init', '--pull', 'never', '--network', 'none',
    '--user', `${process.getuid!()}:${process.getgid!()}`, '--workdir', process.cwd(),
    ...[...mounts].flatMap(path => ['--volume', `${path}:${path}`]),
    ...Object.entries(environment).flatMap(([name, value]) => ['--env', `${name}=${value}`]),
    image, ...command], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise<{ status: number | null; error: Error | undefined; stdout: string; stderr: string }>(resolve => {
    let stdout = '';
    let stderr = '';
    let error: Error | undefined;
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', failure => { error = failure; });
    child.once('close', status => resolve({ status, error, stdout, stderr }));
  });
};

const isolate = async (): Promise<string | void> => {
  if (process.platform !== 'linux') return `${process.platform} has no Linux network namespaces`;
  if (loopbackOnly()) return run('loopback-only namespace', command[0]!, command.slice(1));
  const unshareArgs = ['--user', '--map-root-user', '--net', '--pid', '--fork', '--mount-proc', '--kill-child=SIGTERM', '--', 'sh', '-c'];
  const unshare = failure('unshare', [...unshareArgs, 'ip link set lo up']);
  if (!unshare) {
    console.error('netns: running under unshare --user --map-root-user --net --pid');
    return run('unshare', 'unshare', [...unshareArgs, 'ip link set lo up && exec "$@"', 'netns', ...command]);
  }
  if (process.arch !== 'x64') return `unshare unavailable (${unshare}); docker unavailable (image requires x64, found ${process.arch})`;
  const dockerfile = readFileSync(join(root, 'scripts/netns.Dockerfile'));
  const image = `technitium-axi-netns:${createHash('sha256').update(dockerPlatform).update('\0').update(dockerfile).digest('hex').slice(0, 12)}`;
  const docker = failure('docker', ['info', '--format', '{{.ServerVersion}}'])
    ?? (failure('docker', ['image', 'inspect', image]) && failure('docker', ['build', '--platform', dockerPlatform, '--tag', image, '-'], dockerfile));
  if (docker) return `unshare unavailable (${unshare}); docker unavailable (${docker})`;
  const cache = spawnSync('npm', ['config', 'get', 'cache'], { encoding: 'utf8' });
  const cacheError = failureReason('npm config get cache', cache);
  if (cacheError) return `unshare unavailable (${unshare}); docker unavailable (cannot resolve npm cache: ${cacheError})`;
  const container = await dockerCreate(image, cache.stdout.trim());
  const create = failureReason('docker create', container);
  if (create) return `unshare unavailable (${unshare}); docker unavailable (${create})`;
  const id = container.stdout.trim();
  if (cancelled) return stopContainer(id, cancelled);
  console.error(`netns: running under docker --network none (${image})`);
  return run('docker', 'docker', ['start', '--attach', id], id);
};

for (const signal of signals) process.on(signal, cancel);
const unavailable = await isolate().finally(() => {
  for (const signal of signals) process.off(signal, cancel);
});
if (cancelled) process.exitCode = 128 + constants.signals[cancelled];
else if (unavailable && process.env.TECHNITIUM_AXI_TEST_REQUIRE_NETNS === '1') {
  console.error(`netns: unavailable: ${unavailable}`);
  process.exitCode = 2;
} else if (unavailable) console.error(`netns: skipped ${command.join(' ')}: no loopback-only network namespace (${unavailable})`);
