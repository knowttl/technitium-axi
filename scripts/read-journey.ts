import assert from 'node:assert/strict';
import type { JourneyContext, RunResult, CatalogueOutput } from './journey-types.ts';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decode } from '@toon-format/toon';
import { crc32 } from 'node:zlib';
import { monitorJourney } from './monitor-journey.ts';
import { serverRData } from './record-shapes.ts';
import monitor from '../tests/fixtures/monitor-reads.json' with { type: 'json' };
import type { VendorResponse } from './vendor-fixture.ts';

interface ReadContext extends Omit<JourneyContext, 'executable'> {
  executable?: string; selectedToken?: string;
  configureHosted?: (tokenKind: string) => Promise<void>;
  invokeHosted?: (args: string[], json: boolean) => Promise<RunResult & { value: unknown }>;
}

type MatrixRow = Omit<Parameters<typeof monitorJourney>[0]['row'], 'parameters'> & {
  text?: string;
  parameters: { name: string; flag: string; requested: string; location: string; invalid: string | null; required: boolean }[];
  scenarios?: { response?: Record<string, unknown>; patch?: Record<string, unknown>; omit?: string[]; httpStatus?: number;
    errorEnvelope?: { server: string; status: 'error'; errorMessage: string };
    omitInputs?: string[]; inputs?: Record<string, string>; error?: string; expected?: Record<string, unknown>; name: string }[];
};
interface RecordInput { type: string; updated: Record<string, unknown> }
type Inventory = CatalogueOutput;

export const monitorTasks = Object.keys(monitor.operations).map(id => `B2.${id}`);
const adminCases = JSON.parse(await readFile(new URL('../tests/fixtures/admin-read-cases.json', import.meta.url), 'utf8'));
export const readTasks = ['B2.01', 'B2.02', 'B2.03', 'B2.04', 'B2.05', 'B2.admin-reads', ...monitorTasks, ...Object.keys(adminCases.operations).map(id => `B2.${id}`)];
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

// Stored ZIP records keep independently reviewed entry names and payload bytes visible.
export function archive(names: string[]) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const name of names) {
    const filename = Buffer.from(name);
    const bytes = name.endsWith('/.exists') ? Buffer.alloc(0) : Buffer.from(`SYNTHETIC-${name}`);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(bytes), 14); header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, bytes);
    const index = Buffer.alloc(46);
    index.writeUInt32LE(0x02014b50); index.writeUInt16LE(20, 4); index.writeUInt16LE(20, 6);
    index.writeUInt32LE(crc32(bytes), 16); index.writeUInt32LE(bytes.length, 20); index.writeUInt32LE(bytes.length, 24);
    index.writeUInt16LE(filename.length, 28); index.writeUInt32LE(offset, 42);
    central.push(index, filename);
    offset += header.length + filename.length + bytes.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(names.length, 8); end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

export async function readJourney({ task, temporary, env, run, executable, vendors, invokeHosted, selectedToken, configureHosted }: ReadContext): Promise<string[]> {
  const matrix = JSON.parse(await readFile(new URL('../tests/fixtures/read-matrix.json', import.meta.url), 'utf8')) as { operations: MatrixRow[] };
  const selected = task.startsWith('B2.OP-') ? task.slice(3) : undefined;
  const adminTask = task === 'B2.admin-reads' || (selected !== undefined && Object.hasOwn(adminCases.operations, selected));
  if (adminTask) matrix.operations = matrix.operations.filter(row => selected ? row.operation === selected : Object.hasOwn(adminCases.operations, row.operation));
  const worlds = JSON.parse(await readFile(new URL('../tests/fixtures/archive-worlds.json', import.meta.url), 'utf8')) as typeof import('../tests/fixtures/archive-worlds.json');
  const directory = join(temporary, invokeHosted ? 'hosted-reads' : 'reads');
  await mkdir(directory, { mode: 0o700 });
  const config = join(directory, 'config.json');
  const token = selectedToken ?? 'SYNTHETIC-read-"/+=canary';
  vendors.tokens.set('alpha', token);
  const profile = { origin: vendors.origins[0], auth: 'token', tokenKind: 'api', token: { env: 'READ_TOKEN' },
    caFile: vendors.caFile, tlsServerName: 'localhost' };
  const configure = async (tokenKind: string) => configureHosted ? configureHosted(tokenKind)
    : writeFile(config, JSON.stringify({ version: 1, profiles: { alpha: { ...profile, tokenKind } } }), { mode: 0o600 });
  await configure('api');
  const invoke = async (args: string[], json = true) => {
    if (invokeHosted) return await invokeHosted(args, json);
    const result = await run(executable!, [...args, ...(json ? ['--json'] : []), ...(args[0] === 'inventory' ? [] : ['--config', config])], { env: { ...env, READ_TOKEN: token } });
    assert.equal(result.stderr, '');
    assert.ok(!result.stdout.includes(token));
    return { ...result, value: json ? JSON.parse(result.stdout) : decode(result.stdout) };
  };
  const success = async (...args: Parameters<typeof invoke>) => {
    const result = await invoke(...args);
    assert.equal(result.code, 0, `${args[0].join(' ')}: ${result.stdout}`);
    return result.value;
  };
  const fail = async (args: string[], code: string) => {
    const result = await invoke(args);
    assert.notEqual(result.code, 0, result.stdout);
    if (invokeHosted && code === 'USAGE') assert.ok(['USAGE', 'INVALID_INPUT'].includes(result.value.error.code), result.stdout);
    else assert.equal(result.value.error.code, code, result.stdout);
    return result.value;
  };
  const argumentsFor = (row: MatrixRow) => [...row.command.split(' '), ...row.parameters.flatMap(parameter => [parameter.flag, parameter.requested])];
  const respond = (row: MatrixRow) => vendors.responders.set(row.path, () => ({ body: row.response }));
  const checks = [];
  if (task === 'B2.05') {
    for (const selected of monitorTasks) checks.push(...await monitorJourney({ row: matrix.operations.find(row => row.operation === selected.slice(3))!,
      directory, vendors, success, fail, archive, components: worlds.backupComponents }));
    return checks;
  }
  if (monitorTasks.includes(task)) return await monitorJourney({ row: matrix.operations.find(row => row.operation === selected)!,
    directory, vendors, success, fail, archive, components: worlds.backupComponents });
  if (task === 'B2.01' || adminTask) {
    if (task === 'B2.01') {
      const codec = JSON.parse(await readFile(new URL('../package.json', import.meta.resolve('@toon-format/toon')), 'utf8'));
      assert.equal(codec.version, '2.3.1', 'The journey decoder must match the Artium TOON contract');
      const profileRow = matrix.operations.find(row => row.operation === 'OP-012');
      respond(profileRow!);
      const profileOutput = await success([...argumentsFor(profileRow!), '--full'], false);
      assert.deepEqual(profileOutput.response, profileRow!.ordinaryResponse);
      assert.deepEqual(profileOutput.output.collections, {
        memberOfGroups: { returned: 1, available: 1, complete: true },
        sessions: { returned: 2, available: 2, complete: true },
      });
      checks.push('packaged-toon-2.3.1-collections-compatibility');
      const inventory = await success(['inventory']) as Inventory;
      const readControls = ['--fields', '--full', '--max-pages'];
      const expectedControls = [
        ['zone export', []],
        ['dashboard metrics text', ['--full']],
        ['dashboard metrics json', ['--fields', '--full']],
        ['app config get', []],
        ['zone list', readControls],
        ['log query', readControls],
      ] as const;
      for (const [command, controls] of expectedControls) {
        const entry = inventory.commands.find(item => item.command === command)!;
        assert.deepEqual(entry.flags.filter(flag => readControls.includes(flag)), controls, `${command} inventory read controls`);
      }
      if (!invokeHosted) {
        const help = await success(['zone', 'export', '--help']);
        assert.deepEqual(help.flags, ['--json', '--help', '--config', '--profile', '--result-file',
          '--max-bytes', '--max-requests', '--max-elapsed-ms', '--node', '--zone']);
        await fail(['zone', 'export', '--zone', 'example.test', '--full'], 'USAGE');
        for (const flag of ['--fields', '--max-pages']) {
          for (const args of [['zone', 'export', flag], [flag, '--help', 'zone', 'export']]) {
            const unsupported = await fail(args, 'USAGE');
            assert.deepEqual(unsupported.help, [`Valid flags: ${[...help.flags, '--version', '-v', '-V'].join(', ')}`], args.join(' '));
          }
        }
        const missing = await fail(['zone', 'export', '--zone'], 'USAGE');
        assert.deepEqual(missing.help, ['Use --zone <value>']);
      }
      assert.deepEqual(inventory.commands.filter(command => command.operation && command.effect === 'read').map(command => command.operation).sort(),
        ['OP-001', 'OP-006', ...matrix.operations.map(row => row.operation)].sort());
      const writes = inventory.commands.filter(command => command.operation && command.effect !== 'read');
      assert.deepEqual(writes.map(command => command.operation).sort(),
        ['OP-002', 'OP-003', 'OP-004', 'OP-005', 'OP-007', 'OP-008', 'OP-009', 'OP-010', 'OP-011', 'OP-013', 'OP-019', 'OP-022', 'OP-023', 'OP-025', 'OP-026', 'OP-027', 'OP-028', 'OP-029', 'OP-030', 'OP-032', 'OP-034', 'OP-035', 'OP-036', 'OP-039', 'OP-040', 'OP-041', 'OP-042', 'OP-043', 'OP-044', 'OP-045', 'OP-046', 'OP-047', 'OP-048', 'OP-049', 'OP-051', 'OP-052', 'OP-054', 'OP-055', 'OP-057', 'OP-058', 'OP-059', 'OP-060', 'OP-063', 'OP-064', 'OP-065', 'OP-066', 'OP-070', 'OP-071', 'OP-072', 'OP-073', 'OP-074', 'OP-076', 'OP-077', 'OP-080', 'OP-082', 'OP-083', 'OP-085', 'OP-087', 'OP-088', 'OP-089', 'OP-092', 'OP-093', 'OP-094', 'OP-095', 'OP-096', 'OP-097', 'OP-099', 'OP-100', 'OP-102', 'OP-104', 'OP-105', 'OP-107', 'OP-109', 'OP-110', 'OP-113', 'OP-115', 'OP-116', 'OP-117', 'OP-119', 'OP-120', 'OP-121', 'OP-122', 'OP-123', 'OP-124', 'OP-126', 'OP-127', 'OP-128', 'OP-129', 'OP-130', 'OP-131', 'OP-132', 'OP-133', 'OP-136', 'OP-137', 'OP-140', 'OP-142', 'OP-143']);
      for (const command of writes) {
        assert.equal(command.effect, command.operation === 'OP-077' ? 'conditional' : 'write');
        assert.deepEqual(command.flags, ['--json', '--help', '--config', '--profile', '--input-file', '--execute', '--confirm', '--result-file', '--reconcile', ...(['OP-119', 'OP-120', 'OP-127', 'OP-128', 'OP-132'].includes(command.operation!) ? ['--reconcile-profile'] : [])]);
        assert.deepEqual(command.input!.envelope, ['parameters', 'baseline', 'upload']);
      }
    }
    for (const row of matrix.operations.filter(row => row.kind === 'json')) {
      respond(row);
      const args = [...argumentsFor(row), ...(row.operation === 'OP-075' ? [] : ['--full'])];
      const expectedForm = new URLSearchParams(row.parameters.filter(parameter => parameter.location === 'form').map(parameter => [parameter.name, parameter.requested]));
      const actual = await success(args);
      if (row.operation === 'OP-075') assert.equal(actual.sha256, hash(JSON.stringify(row.response)));
      else assert.deepEqual(actual.response, row.ordinaryResponse, `${row.operation} approved output differs`);
      const trace = vendors.traces.at(-1);
      assert.equal(trace!.path, row.path);
      assert.equal(trace!.method, 'POST');
      assert.equal(trace!.inputHash, hash(expectedForm.toString()));
      assert.equal(trace!.bearerHash, hash(token));
      if (row.operation !== 'OP-012') {
        const toon = await success(args, false);
        assert.deepEqual({ ...toon, result: undefined }, { ...actual, result: undefined });
      }
      const invalid = row.parameters.find(parameter => parameter.invalid !== null);
      const required = row.parameters.find(parameter => parameter.required);
      if (invalid || required) {
        const parameter = invalid ?? required;
        const failing = [...args];
        const index = failing.indexOf(parameter!.flag);
        failing.splice(index, 2, ...(invalid ? [parameter!.flag, parameter!.invalid!] : []));
        const count = vendors.traces.length;
        await fail(failing, 'USAGE');
        assert.equal(vendors.traces.length, count, 'Invalid read input reached the vendor');
      } else {
        vendors.responders.set(row.path, () => ({ body: { status: 'ok' } }));
        await fail(args, 'UPSTREAM_INVALID');
      }
      for (const scenario of row.scenarios ?? []) {
        const response = scenario.response ?? { ...row.response.response, ...scenario.patch };
        for (const key of scenario.omit ?? []) delete response[key];
        vendors.responders.set(row.path, () => scenario.httpStatus
          ? { status: scenario.httpStatus, bytes: Buffer.alloc(0) }
          : { body: scenario.errorEnvelope ?? { status: 'ok', response } });
        const scenarioArgs = [...row.command.split(' '), ...row.parameters.filter(parameter => !(scenario.omitInputs ?? []).includes(parameter.name))
          .flatMap(parameter => [parameter.flag, scenario.inputs?.[parameter.name] ?? parameter.requested]),
          ...(row.operation === 'OP-075' ? [] : ['--full'])];
        if (scenario.errorEnvelope) {
          const expected = scenario.errorEnvelope.errorMessage;
          const failure = await fail(scenarioArgs, 'UPSTREAM_ERROR');
          assert.ok(failure.error.message.includes(expected), `${row.operation}: ${scenario.name} should report ${expected}`);
        } else if (scenario.error) await fail(scenarioArgs, scenario.error);
        else {
          assert.deepEqual((await success(scenarioArgs)).response, scenario.expected ?? response, `${row.operation}: ${scenario.name}`);
          if (scenario.expected) {
            const destination = join(directory, `${row.operation}-scenario.result`);
            const preserved = await success([...scenarioArgs, '--result-file', destination]);
            const bytes = Buffer.from(JSON.stringify({ status: 'ok', response }));
            assert.deepEqual(await readFile(destination), bytes);
            assert.equal(preserved.result.sha256, hash(bytes));
            assert.deepEqual(preserved.response, scenario.expected);
          }
        }
      }
    }
    if (task === 'B2.01') {
      const options = matrix.operations.find(row => row.operation === 'OP-031');
      vendors.responders.set(options!.path, () => ({ body: { status: 'ok', response: { ...options!.response.response, catalog: 'catalog1' } } }));
      assert.equal((await success(argumentsFor(options!))).response.catalog, 'catalog1');
      vendors.responders.set(options!.path, () => ({ body: { status: 'ok', response: { ...options!.response.response, catalog: 7 } } }));
      await fail(argumentsFor(options!), 'UPSTREAM_INVALID');
    }
    if (!adminTask) checks.push('read-contracts-and-wire-matrix');
  }
  if (task === 'B2.02' || adminTask) {
    for (const row of matrix.operations.filter(row => row.kind !== 'json' || ['OP-075', 'OP-079', 'OP-050'].includes(row.operation))) {
      const bytes = row.kind === 'json' ? Buffer.from(JSON.stringify(row.response)) : row.kind === 'zip'
        ? Buffer.from('504b0506000000000000000000000000000000000000', 'hex')
        : Buffer.from(row.text ?? (row.kind === 'csv' ? 'name,value\nsynthetic,7\n' : 'SYNTHETIC-download-bytes\n'));
      const contentType = row.kind === 'json' ? 'application/json' : row.kind === 'zip' ? 'application/zip' : row.kind === 'csv' ? 'text/csv' : 'text/plain';
      vendors.responders.set(row.path, () => ({ bytes, contentType, ...(row.operation === 'OP-125' ? { headers: { 'last-modified': worlds.baseline } } : {}) }));
      const destination = join(directory, `${row.operation}.result`);
      const value = await success([...argumentsFor(row), '--result-file', destination]);
      assert.equal(vendors.traces.at(-1)!.inputHash, hash(new URLSearchParams(row.parameters.filter(parameter => parameter.location === 'form').map(parameter => [parameter.name, parameter.requested])).toString()));
      assert.deepEqual(await readFile(destination), bytes);
      assert.equal(value.result.sha256, hash(bytes));
      assert.equal((await stat(destination)).mode & 0o777, 0o600);
      for (const canary of ['SYNTHETIC-opaque-canary', 'SYNTHETIC-tsig-canary', 'SYNTHETIC-proxy-canary']) assert.ok(!JSON.stringify(value).includes(canary));
      if (row.operation === 'OP-079' && !invokeHosted) {
        const hidden = await success([...argumentsFor(row), '--full']);
        assert.equal(hidden.response.proxy.password, '[REDACTED]');
        assert.equal(hidden.response.tsigKeys[0].sharedSecret, '[REDACTED]');
        assert.deepEqual(hidden.secrets, { hidden: true, help: 'Set showSecrets: true in the profile, or TECHNITIUM_AXI_SHOW_SECRETS=true for an environment profile, to show vendor secrets.' }, 'Hidden vendor secrets name the setting that shows them');
        assert.equal((await success([...argumentsFor(row), '--fields', 'version'])).secrets, undefined, 'No notice when the output holds no hidden value');
        vendors.responders.set(row.path, () => ({ body: { status: 'ok', response: { ...row.response.response, proxy: null, tsigKeys: [], dnsServerDomain: '[REDACTED]' } } }));
        const literal = await success([...argumentsFor(row), '--full']);
        assert.equal(literal.response.dnsServerDomain, '[REDACTED]');
        assert.equal(literal.secrets, undefined, 'Server text that looks like the marker is not a hidden value');
        vendors.responders.set(row.path, () => ({ bytes, contentType }));
        await writeFile(config, JSON.stringify({ version: 1, profiles: { alpha: { ...profile, showSecrets: true } } }), { mode: 0o600 });
        const shown = await success([...argumentsFor(row), '--full']);
        assert.equal(shown.response.proxy.password, 'SYNTHETIC-proxy-canary');
        assert.equal(shown.response.tsigKeys[0].sharedSecret, 'SYNTHETIC-tsig-canary');
        assert.equal(shown.response.tsigKeys[0].keyName, 'key-1', 'The rest of the answer stays');
        assert.equal(shown.secrets, undefined);
        await configure('api');
      }
      vendors.responders.set(row.path, () => ({ body: { status: 'error', errorMessage: token } }));
      await fail([...argumentsFor(row), '--result-file', destination], 'UPSTREAM_ERROR');
      assert.deepEqual(await readFile(destination), bytes, 'Failed read replaced the last valid result');
    }
    if (task === 'B2.02') {
      // Read-back matrix generated from the write fixture rows: every record type must round-trip all of its rData fields.
      const records = JSON.parse(await readFile(new URL('../tests/fixtures/record-inputs.json', import.meta.url), 'utf8')).rows as RecordInput[];
      const serverData = (row: RecordInput) => serverRData(row.updated);
      const get = matrix.operations.find(row => row.operation === 'OP-050');
      const cache = matrix.operations.find(row => row.operation === 'OP-053');
      const allowed = matrix.operations.find(row => row.operation === 'OP-056');
      const answer = (row: MatrixRow, mapped: (record: RecordInput, index: number) => unknown) => vendors.responders.set(row.path, () => ({ body: { status: 'ok', response: {
        ...row.response.response, records: records.map((record, index) => mapped(record, index)) } } }));
      answer(get!, (record, index) => ({ disabled: false, name: `r${index}.alpha.example.test`, type: String(record.type), ttl: 60, rData: serverData(record), dnssecStatus: 'Unknown' }));
      const getFull = await success([...argumentsFor(get!), '--full']);
      assert.deepEqual(getFull.response.records.map((record: { rData: unknown }) => record.rData), records.map(serverData), 'zone record get read-back');
      assert.equal(getFull.output.complete, true);
      assert.equal(getFull.output.omittedFields, undefined);
      for (const row of [cache, allowed]) {
        answer(row!, (record, index) => ({ name: `r${index}.alpha.example.test`, type: String(record.type), ttl: 60, rData: serverData(record) }));
        const listed = await success([...argumentsFor(row!), '--full']);
        assert.deepEqual(listed.response.records.map((record: { rData: unknown }) => record.rData), records.map(serverData), `${row!.operation} read-back`);
        assert.equal(listed.output.complete, true);
      }
      answer(cache!, (_record, index) => ({ name: `n${index}.alpha.example.test`, type: 'A', ttl: '30 (30 sec)', rData: { dataType: 'DnsSpecialCacheRecordData', data: 'NXDOMAIN' } }));
      const negative = await success([...argumentsFor(cache!), '--full']);
      assert.deepEqual(negative.response.records[0].rData, { dataType: 'DnsSpecialCacheRecordData', data: 'NXDOMAIN' });
      answer(get!, (_record, index) => ({ disabled: false, name: `r${index}.alpha.example.test`, type: 'MX', ttl: 60, rData: { preference: 1, exchange: 'mx.example.test', futureField: 'x' } }));
      const unlisted = await success([...argumentsFor(get!), '--full']);
      assert.equal(unlisted.output.complete, false);
      assert.deepEqual(unlisted.output.omittedFields, { 'response.records[].rData': ['futureField'] });
      const dnssec = matrix.operations.find(row => row.operation === 'OP-038');
      respond(dnssec!);
      const signed = await success([...argumentsFor(dnssec!), '--full']);
      assert.equal(signed.response.nsec3Iterations, 2);
      assert.equal(signed.response.nsec3SaltLength, 8);
      assert.equal(signed.response.dnssecPrivateKeys[0].algorithmNumber, 13);
      assert.equal(signed.output.omittedFields, undefined);
      vendors.responders.set(dnssec!.path, () => ({ body: { status: 'ok', response: { ...dnssec!.response.response, futureField: 1 } } }));
      const future = await success([...argumentsFor(dnssec!), '--full']);
      assert.equal(future.output.complete, false);
      assert.deepEqual(future.output.omittedFields, { response: ['futureField'] });
      const update = matrix.operations.find(row => row.operation === 'OP-014');
      vendors.responders.set(update!.path, () => ({ body: { status: 'ok', response: { updateAvailable: false, updateVersion: null, currentVersion: '15.4',
        updateTitle: null, updateMessage: null, downloadLink: null, instructionsLink: null, changeLogLink: null, dnsServerEnableCheckForUpdate: true } } }));
      const checked = await success(argumentsFor(update!));
      assert.equal(checked.response.updateAvailable, false);
      assert.equal(checked.response.downloadLink, null);
      vendors.responders.set(update!.path, () => ({ body: { status: 'ok', response: { ...update!.response.response, downloadLink: 7 } } }));
      await fail(argumentsFor(update!), 'UPSTREAM_INVALID');
    }
    for (const world of matrix.operations.some(row => row.operation === 'OP-125') ? worlds.transferWorlds : []) {
      const bytes = archive(world.entries);
      const row = matrix.operations.find(row => row.operation === 'OP-125');
      vendors.responders.set(row!.path, () => ({ bytes, contentType: 'application/zip', headers: { 'last-modified': worlds.baseline } }));
      const destination = join(directory, `${world.name}.zip`);
      const value = await success([...row!.command.split(' '), '--include-zones', world.includeZones,
        '--if-modified-since', worlds.baseline, '--result-file', destination]);
      assert.deepEqual(await readFile(destination), bytes);
      assert.equal(value.result.sha256, hash(bytes));
      assert.equal(vendors.traces.at(-1)!.headers['if-modified-since'], worlds.baseline);
      assert.equal(vendors.traces.at(-1)!.inputHash, hash(new URLSearchParams({ includeZones: world.includeZones }).toString()));
    }
    if (!adminTask) checks.push('exact-protected-formats-and-json-error-refusal');
  }
  if (task === 'B2.03' || (adminTask && (!selected || selected === 'OP-020'))) {
    const row = matrix.operations.find(row => row.operation === 'OP-020');
    const zones = Array.from({ length: 203 }, (_, index) => ({ name: `z${index}.example.test`, type: 'Primary', disabled: false }));
    vendors.responders.set(row!.path, (_request, body) => {
      const page = Number(new URLSearchParams(body.toString()).get('pageNumber'));
      return { body: { status: 'ok', response: { zones: zones.slice((page - 1) * 100, page * 100), pageNumber: page, totalPages: 3, totalZones: 203 } } };
    });
    const first = await success(['zone', 'list']);
    assert.equal(first.response.zones.length, 100);
    assert.equal(first.output.complete, false);
    assert.equal(first.output.nextPage, 2);
    const full = await success(['zone', 'list', '--full']);
    assert.deepEqual(full.response.zones, zones);
    assert.equal(full.output.complete, true);
    const bounded = await success(['zone', 'list', '--full', '--max-pages', '2']);
    assert.equal(bounded.response.zones.length, 200);
    assert.equal(bounded.output.complete, false);
    assert.equal(bounded.output.nextPage, 3);
    const selectedFields = await success(['zone', 'list', '--fields', 'name', '--full']);
    assert.deepEqual(selectedFields.response.zones, zones.map(({ name }) => ({ name })));
    assert.equal(selectedFields.output.complete, true);
    const large = Array.from({ length: 12001 }, (_, index) => ({ name: `large${index}.example.test` }));
    vendors.responders.set(row!.path, (_request, body) => {
      const params = new URLSearchParams(body.toString());
      const pageNumber = Number(params.get('pageNumber'));
      const pageSize = Number(params.get('zonesPerPage'));
      return { body: { status: 'ok', response: { pageNumber, totalPages: Math.ceil(large.length / pageSize),
        totalZones: large.length, zones: large.slice((pageNumber - 1) * pageSize, pageNumber * pageSize) } } };
    });
    for (const [pageSize, delivered, nextPage] of [[2000, 10000, 6], [3000, 9000, 4]] as const) {
      const args = ['zone', 'list', '--full', '--zones-per-page', String(pageSize), '--max-pages', '6'];
      const result = await success(args);
      assert.equal(result.output.nextPage, nextPage, `Resume at the first undelivered page of ${pageSize} zones`);
      assert.equal(result.output.complete, false);
      assert.equal(result.output.pages, nextPage - 1);
      assert.equal(result.response.zones.length, delivered);
      const resumed = await success([...args, '--page-number', String(nextPage)]);
      assert.equal(resumed.output.complete, true);
      assert.deepEqual([...result.response.zones, ...resumed.response.zones], large, 'Continuation must deliver every zone exactly once');
    }
    const beforeOversized = vendors.traces.length;
    await fail(['zone', 'list', '--full', '--zones-per-page', '10001'], 'USAGE');
    await fail(['zone', 'list', '--zones-per-page', '101'], 'USAGE');
    assert.equal(vendors.traces.length, beforeOversized, 'Oversized pages must be rejected before reaching the vendor');
    const empty = { pageNumber: 0, totalPages: 0, totalZones: 0, zones: [] };
    for (const args of [['zone', 'list'], ['zone', 'list', '--full'], ['zone', 'list', '--page-number', '2']]) {
      vendors.responders.set(row!.path, () => ({ body: { status: 'ok', response: empty } }));
      const result = await success(args);
      assert.deepEqual(result.response, empty);
      assert.equal(result.output.complete, true);
      assert.equal(result.output.requests, 1);
      assert.equal(result.output.nextPage, undefined);
    }
    for (const ending of [empty, { ...empty, totalPages: 1 }, { ...empty, totalZones: 1 }, { ...empty, zones: [zones[0]] },
      { ...empty, pageNumber: 3 }]) {
      for (const subsequent of [false, true]) {
        vendors.responders.set(row!.path, (_request, body) => {
          const page = Number(new URLSearchParams(body.toString()).get('pageNumber'));
          return { body: { status: 'ok', response: subsequent && page === 1
            ? { zones: [zones[0]], pageNumber: 1, totalPages: 2, totalZones: 2 } : ending } };
        });
        if (ending === empty) {
          const result = await success(['zone', 'list', '--full']);
          assert.deepEqual(result.response.zones, subsequent ? [zones[0]] : []);
          assert.equal(result.output.pages, subsequent ? 2 : 1);
          assert.equal(result.output.complete, !subsequent);
          if (subsequent) assert.equal(result.output.stoppedBy, 'PROVIDER_TOTAL_MISMATCH');
        } else await fail(['zone', 'list', '--full'], 'UPSTREAM_INVALID');
      }
    }
    let attempts = 0;
    vendors.responders.set(row!.path, () => ++attempts === 1 ? { status: 503, body: {} } : { body: row!.response });
    assert.equal((await success(argumentsFor(row!))).response.zones.length, (row!.response.response.zones as unknown[]).length);
    assert.equal(attempts, 2);
    await configure('single-use');
    attempts = 0;
    await fail(argumentsFor(row!), 'UPSTREAM_HTTP');
    assert.equal(attempts, 1);
    attempts = 0;
    vendors.responders.set(row!.path, () => ++attempts === 1
      ? { body: { status: 'ok', response: { zones: [zones[0]], pageNumber: 1, totalPages: 2, totalZones: 2 } } }
      : { body: { status: 'invalid-token' } });
    const singleUse = await success(['zone', 'list', '--full']);
    assert.deepEqual(singleUse.response.zones, [zones[0]], 'Single-use paging must preserve the completed page');
    assert.equal(singleUse.output.complete, false);
    assert.equal(singleUse.output.nextPage, 2);
    assert.equal(attempts, 1, 'Single-use paging must send exactly one vendor request');
    await configure('api');
    for (const [response, code] of [
      [{ status: 429, body: {}, headers: { 'retry-after': '9' } }, 'RATE_LIMITED'],
      [{ status: 403, body: {} }, 'PERMISSION_DENIED'],
      [{ status: 404, bytes: Buffer.alloc(0) }, 'UNSUPPORTED_OPERATION'],
      [{ body: { status: 'invalid-token' } }, 'AUTH_REQUIRED'],
      [{ body: { status: '2fa-required' } }, 'TWO_FACTOR_REQUIRED'],
      [{ body: { status: 'error', errorMessage: token } }, 'UPSTREAM_ERROR'],
      [{ bytes: Buffer.from('{') }, 'UPSTREAM_INVALID'],
      [{ body: { status: 'ok', response: {} } }, 'UPSTREAM_INVALID'],
      [{ body: { status: 'ok', response: { zones: 'wrong' } } }, 'UPSTREAM_INVALID'],
    ] satisfies [VendorResponse, string][]) {
      vendors.responders.set(row!.path, () => response!);
      await fail(argumentsFor(row!), code!);
    }
    respond(row!);
    await fail([...argumentsFor(row!), '--max-bytes', '10'], 'RESPONSE_LIMIT');
    if (!adminTask) checks.push('paging-caps-retries-and-structured-errors');
  }
  if (task === 'B2.04') {
    const before = vendors.traces.length;
    const inventory = await success(['inventory']) as Inventory;
    const backup = inventory.commands.find(command => command.operation === 'OP-084')!.archive!;
    const transfer = inventory.commands.find(command => command.operation === 'OP-125')!.archive!;
    assert.deepEqual(backup, transfer);
    assert.deepEqual(Object.keys(backup.backup).sort(), Object.keys(worlds.backupComponents).sort());
    assert.deepEqual(backup.backup.zones, ['zones/*.zone']);
    assert.equal(transfer.transfer.appEntries.unchanged, 'apps/<name>/.exists');
    assert.equal(transfer.transfer.response.status, 200);
    assert.equal(transfer.transfer.response.contentType, 'application/zip');
    assert.ok(transfer.transfer.excludedEntries.includes('zones/*.zone'));
    assert.equal(vendors.traces.length, before, 'Archive review must not execute a transfer');
    checks.push('source-reviewed-backup-and-transfer-entry-map');
  }
  if (adminTask) checks.push(`${task}:read-contracts-and-protected-results`);
  return checks;
}
