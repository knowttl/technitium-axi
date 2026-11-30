import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const command = process.argv.slice(2);
assert.ok(command.length > 0, 'usage: node scripts/netns.ts <command> [arguments...]');

const failureReason = (binary: string, result: SpawnSyncReturns<string>): string | undefined => {
  if (result.status === 0) return undefined;
  return result.error?.message ?? (result.stderr?.trim().split('\n').at(-1) || `${binary} exited with status ${result.status}`);
};
const failure = (binary: string, args: string[], input?: Buffer): string | undefined =>
  failureReason(binary, spawnSync(binary, args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', input ? 'inherit' : 'pipe'] }));
const finish = (tier: string, result: SpawnSyncReturns<Buffer>): undefined => {
  if (result.error) console.error(`netns: ${tier}: ${result.error.message}`);
  process.exitCode = result.status ?? 1;
};
const loopbackOnly = (): boolean => readFileSync('/proc/net/dev', 'utf8').trim().split('\n').slice(2)
  .map(line => line.split(':')[0]!.trim()).join() === 'lo';

const dockerCreate = (image: string, npmCache: string): SpawnSyncReturns<string> => {
  const mounts = new Set([root, process.cwd(), npmCache].filter(path => isAbsolute(path) && existsSync(path)));
  const environment = {
    HOME: '/tmp', npm_config_cache: npmCache, PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    ...(process.env.npm_config_offline ? { npm_config_offline: process.env.npm_config_offline } : {}),
  };
  return spawnSync('docker', ['create', '--rm', '--init', '--pull', 'never', '--network', 'none',
    '--user', `${process.getuid!()}:${process.getgid!()}`, '--workdir', process.cwd(),
    ...[...mounts].flatMap(path => ['--volume', `${path}:${path}`]),
    ...Object.entries(environment).flatMap(([name, value]) => ['--env', `${name}=${value}`]),
    image, ...command], { encoding: 'utf8' });
};

const isolate = (): string | undefined => {
  if (process.platform !== 'linux') return `${process.platform} has no Linux network namespaces`;
  if (loopbackOnly()) return finish('loopback-only namespace', spawnSync(command[0]!, command.slice(1), { stdio: 'inherit' }));
  const unshareArgs = ['--user', '--map-root-user', '--net', '--pid', '--fork', '--mount-proc', '--kill-child=SIGTERM', '--', 'sh', '-c'];
  const unshare = failure('unshare', [...unshareArgs, 'ip link set lo up']);
  if (!unshare) {
    console.error('netns: running under unshare --user --map-root-user --net --pid');
    return finish('unshare', spawnSync('unshare', [...unshareArgs, 'ip link set lo up && exec "$@"', 'netns', ...command], { stdio: 'inherit' }));
  }
  const dockerfile = readFileSync(join(root, 'scripts/netns.Dockerfile'));
  const image = `technitium-axi-netns:${createHash('sha256').update(dockerfile).digest('hex').slice(0, 12)}`;
  const docker = failure('docker', ['info', '--format', '{{.ServerVersion}}'])
    ?? (failure('docker', ['image', 'inspect', image]) && failure('docker', ['build', '--tag', image, '-'], dockerfile));
  if (docker) return `unshare unavailable (${unshare}); docker unavailable (${docker})`;
  const cache = spawnSync('npm', ['config', 'get', 'cache'], { encoding: 'utf8' });
  const cacheError = failureReason('npm config get cache', cache);
  if (cacheError) return `unshare unavailable (${unshare}); docker unavailable (cannot resolve npm cache: ${cacheError})`;
  const container = dockerCreate(image, cache.stdout.trim());
  const create = failureReason('docker create', container);
  if (create) return `unshare unavailable (${unshare}); docker unavailable (${create})`;
  console.error(`netns: running under docker --network none (${image})`);
  return finish('docker', spawnSync('docker', ['start', '--attach', container.stdout.trim()], { stdio: 'inherit' }));
};

const unavailable = isolate();
if (unavailable && process.env.TECHNITIUM_AXI_TEST_REQUIRE_NETNS === '1') {
  console.error(`netns: unavailable: ${unavailable}`);
  process.exitCode = 2;
} else if (unavailable) console.error(`netns: skipped ${command.join(' ')}: no loopback-only network namespace (${unavailable})`);
