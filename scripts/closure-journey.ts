import assert from 'node:assert/strict';
import type { JourneyContext, CatalogueOutput } from './journey-types.ts';
import type { ReadContract } from '../src/read-contracts.ts';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import source from '../tests/fixtures/source-inventory.json' with { type: 'json' };
import { credentialJourney } from './credential-journey.ts';
import { readJourney } from './read-journey.ts';
import { writeJourney, writeTasks } from './write-journey.ts';
import { fakeVendors } from './vendor-fixture.ts';
import { innerConcurrency, limiter } from './limit.ts';

interface ClosureContext extends Omit<JourneyContext, 'vendors' | 'task'> {
  packageRoot: string; packagePins: Record<string, string>;
}

const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const sorted = (values: string[]) => [...values].sort();

// These inputs are intentionally owned by the credential/command boundary.
const parameterDispositions: Record<string, string> = {
  token: 'Profile bearer header; never a normal argument',
  'OP-002.includeInfo': 'Fixed true for private Standard-session acquisition and identity verification',
  'OP-022.domain': 'Compatibility spelling rejected; zone is the sole creation target',
};

function outcomeTask(operation: string, command: string, readContract?: ReadContract) {
  if (['OP-001', 'OP-006'].includes(operation)) return `B1.${operation}`;
  if (readContract) return readContract.kind === 'json' ? 'B2.01' : 'B2.02';
  if (command.startsWith('user ')) return 'B5.01';
  if (command.startsWith('admin sso user ')) return 'B5.02';
  if (command.startsWith('admin cluster ')) return 'B5.03';
  if (command.startsWith('admin sso ') || command.startsWith('admin ldap ')) return 'B5.sso-ldap';
  if (command.startsWith('admin ')) return 'B5.admin-accounts';
  if (command.startsWith('dhcp ')) return 'B4.dhcp';
  if (command.startsWith('zone dnssec ')) return 'B3.dnssec';
  if (command.startsWith('zone record ')) return 'B3.02';
  if (command.startsWith('cache ') || command.startsWith('allowed ') || command.startsWith('blocked ') || ['OP-019', 'OP-077'].includes(operation)) return 'B3.lists-cache';
  const task = writeTasks.find(task => task.endsWith(`.${operation}`));
  assert.ok(task, `${operation} has no executable outcome journey`);
  return task;
}

export async function closureJourney({ temporary, env, run, executable, packageRoot, packagePins }: ClosureContext) {
  const checks = [];
  // The packed bytes, captured before installation, are the admission authority.
  const admit = async () => {
    for (const [file, expected] of Object.entries(packagePins)) {
      assert.equal(hash(await readFile(join(packageRoot, file))), expected, `Package integrity mismatch: ${file}`);
    }
  };
  await admit();
  for (const file of ['command-inventory.json', 'axi-credential.schema.json', 'bin/technitium-axi.js', 'package.json']) {
    const path = join(packageRoot, file);
    const original = await readFile(path);
    try {
      await writeFile(path, Buffer.concat([original, Buffer.from('\nTAMPERED\n')]));
      await assert.rejects(admit, /Package integrity mismatch/);
    } finally { await writeFile(path, original); }
  }
  await admit();
  checks.push('native:package-admission-and-tamper-refusal');
  const invoke = async (args: string[]) => {
    const result = await run(executable, [...args, '--json'], { env });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.equal(result.stderr, '');
    return JSON.parse(result.stdout);
  };
  const inventory = await invoke(['inventory']) as CatalogueOutput;
  assert.deepEqual(inventory, JSON.parse(await readFile(join(packageRoot, 'command-inventory.json'), 'utf8')));
  assert.deepEqual(await invoke(['schema']), JSON.parse(await readFile(join(packageRoot, 'axi-credential.schema.json'), 'utf8')));
  const { readContracts } = await import(pathToFileURL(join(packageRoot, 'dist/read-contracts.js')).href) as typeof import('../src/read-contracts.ts');
  const { writeContracts } = await import(pathToFileURL(join(packageRoot, 'dist/write-contracts.js')).href) as typeof import('../src/write-contracts.ts');
  const contracts = [...readContracts, ...writeContracts];
  assert.deepEqual(sorted(contracts.map(row => row.id)), sorted(source.operations.map(row => row.id)));
  const commands = inventory.commands.filter(row => row.operation);
  assert.deepEqual(sorted(commands.map(row => row.operation!)), sorted(source.operations.map(row => row.id)));
  assert.equal(commands.length, 143);
  assert.equal(source.operations.flatMap(row => row.capabilities).length, 144);
  assert.equal(source.routes.length, 145);
  assert.equal(source.routes.reduce((count, row) => count + row.methods.length, 0), 287);
  assert.deepEqual(sorted(source.operations.flatMap(row => [row.path, ...row.aliases])), sorted(source.routes.map(row => row.path)));
  // APIDOCS repeats /api/zone/options and omits the leading slash on api/getStats.
  const obsolete = [...new Set([...source.operations.flatMap(row => row.obsolete), ...source.additionalObsoletePaths])];
  assert.equal(obsolete.length, 79);
  const routes = new Map(source.routes.map(row => [row.path, row]));
  for (const operation of source.operations) for (const alias of operation.aliases) {
    assert.equal(routes.get(alias)!.handler, routes.get(operation.path)!.handler, `${alias} changed handler identity`);
  }
  assert.equal(source.operations.flatMap(row => row.aliases).length, 2);
  assert.ok(obsolete.every(path => !routes.has(path)), 'An obsolete spelling is advertised as a supported source route');
  checks.push('native:pinned-routes-aliases-and-obsolete-spellings');
  const concurrency = innerConcurrency();
  const limit = limiter(concurrency);
  const spawnLimit = limiter(concurrency);
  const limitedRun: ClosureContext['run'] = (cmd, argv, options) => spawnLimit(() => run(cmd, argv, options));
  const outcomes = [];
  let parameterCount = 0;
  const helpChecks: { operation: (typeof source.operations)[number]; command: (typeof commands)[number] }[] = [];
  for (const operation of source.operations) {
    const contract = contracts.find(row => row.id === operation.id);
    const command = commands.find(row => row.operation === operation.id)!;
    assert.equal(contract!.path, operation.path, `${operation.id} source path differs`);
    assert.equal(command.command, operation.command, `${operation.id} public command differs`);
    const fields = command.input?.fields ?? command.arguments.map(row => row.name);
    for (const parameter of operation.parameters) {
      const disposition = parameterDispositions[`${operation.id}.${parameter}`] ?? parameterDispositions[parameter];
      assert.ok(fields.includes(parameter) || disposition, `${operation.id}.${parameter} has no public input or reviewed disposition`);
      parameterCount++;
    }
    const capabilities = command.input?.capabilities ?? [operation.id];
    assert.deepEqual(sorted(capabilities), sorted(operation.capabilities), `${operation.id} capability drift`);
    helpChecks.push({ operation, command });
    const task = outcomeTask(operation.id, operation.command, readContracts.find(row => row.id === operation.id));
    outcomes.push(...operation.capabilities.map(capability => ({ capability, operation: operation.id, task })));
  }
  let helpFailed = false;
  const helpResults = await Promise.allSettled(helpChecks.map(({ operation, command }) => limit(async () => {
    if (helpFailed) return;
    try {
      const help = await invoke([...operation.command.split(' '), '--help']);
      assert.equal(help.command, operation.command);
      assert.deepEqual(help.flags, command.flags);
      assert.deepEqual(help.arguments, command.arguments);
    } catch (error) {
      helpFailed = true;
      throw error;
    }
  })));
  for (const result of helpResults) if (result.status === 'rejected') throw result.reason;
  checks.push('native:all-operations-parameters-capabilities-and-public-help');
  const tasks = [...new Set([...outcomes.map(row => row.task), 'B2.05'])];
  const heavyTasks = ['B4.OP-080', 'B3.OP-032', 'B3.02', 'B2.01', 'B2.05', 'B5.03', 'B4.dhcp', 'B5.admin-accounts', 'B3.dnssec', 'B3.OP-022', 'B3.OP-023'];
  const scheduledTasks = [...tasks].sort((a, b) => {
    const ai = heavyTasks.indexOf(a);
    const bi = heavyTasks.indexOf(b);
    return (ai === -1 ? heavyTasks.length : ai) - (bi === -1 ? heavyTasks.length : bi);
  });
  const requests = new Set();
  let passed = 0;
  const audits = await Promise.allSettled(scheduledTasks.map((task, index) => limit(async () => {
    const directory = join(temporary, `audit-${index}`);
    await mkdir(directory, { mode: 0o700 });
    const home = join(directory, 'home');
    await mkdir(home, { mode: 0o700 });
    const taskEnv = { ...env, HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state'),
      APPDATA: join(home, 'config'), LOCALAPPDATA: join(home, 'state') };
    const vendors = await fakeVendors(directory);
    try {
      const context = { task, temporary: directory, env: taskEnv, run: limitedRun, executable, vendors };
      if (task.startsWith('B1.')) await credentialJourney(context);
      else if (task.startsWith('B2.')) await readJourney(context);
      else await writeJourney(context);
      for (const trace of vendors.traces) {
        const route = routes.get(trace.path);
        assert.ok(route, `Unexpected vendor route: ${trace.path}`);
        assert.ok(route.methods.includes(trace.method), `Unexpected vendor method: ${trace.method} ${trace.path}`);
        requests.add(trace.path);
      }
    } finally { await vendors.close(); }
    process.stderr.write(`B6.01: ${++passed}/${tasks.length} outcome journeys passed (${task})\n`);
  })));
  for (const audit of audits) if (audit.status === 'rejected') throw audit.reason;
  for (const task of tasks) checks.push(`native:${task}:outcomes`);
  for (const operation of source.operations) assert.ok(requests.has(operation.path), `${operation.id} never reached the vendor boundary`);
  return { checks, expected: 3 + tasks.length, audit: { revision: source.revision, operations: commands.length, capabilities: outcomes.length,
    apiRoutes: source.routes.length, methodPathCombinations: 287, aliases: 2, obsoleteSpellings: obsolete.length,
    parameters: { reconciled: parameterCount, dispositions: parameterDispositions },
    outcomes: outcomes.map(row => ({ ...row, native: 'passed', hosted: 'release-candidate-check-not-selected' })),
    browserRoutes: source.browserRoutes, exclusions: [],
    scope: 'Pinned catalogue declarations and existing executable outcome journeys; not a new stable-version review or certification of every semantic branch',
    fullManagementComplete: true } };
}
