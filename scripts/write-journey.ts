import type { JourneyContext, WriteInput, WriteArgs } from './journey-types.ts';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import recordMatrix from '../tests/fixtures/record-inputs.json' with { type: 'json' };
import { serverRecords } from './record-shapes.ts';
import { dnssecJourney, dnssecTasks } from './dnssec-journey.ts';
import { listsCacheJourney, listsCacheTasks } from './lists-cache-journey.ts';
import { zoneJourney, zoneTasks } from './zone-journey.ts';
import { settingsJourney, settingsTasks } from './settings-journey.ts';
import { appsRestoreJourney, appsRestoreTasks } from './apps-restore-journey.ts';
import { dhcpJourney, dhcpTasks } from './dhcp-journey.ts';
import { usersJourney, usersTasks } from './users-journey.ts';
import { adminAccountsJourney, adminAccountsTasks } from './admin-accounts-journey.ts';
import { clusterJourney, clusterTasks } from './cluster-journey.ts';
import { readJourney } from './read-journey.ts';
import { ssoLdapJourney, ssoLdapTasks } from './sso-ldap-journey.ts';
import { fakeVendors } from './vendor-fixture.ts';
import { innerConcurrency, runWorkers } from './limit.ts';

interface FixtureRecord { name: string; type: string; ttl: number; rData: Record<string, unknown> }
interface RecordRow {
  type: string; inputType?: string; updateOnly?: boolean; singleton?: boolean;
  data: Record<string, unknown>; updated: Record<string, unknown>; replacement: Record<string, unknown>;
  addOptions?: Record<string, unknown>; updateOptions?: Record<string, unknown>; sibling?: unknown;
  related?: { add: FixtureRecord[]; update: FixtureRecord[] };
}
const matrix: { rows: RecordRow[] } = recordMatrix;

export const writeTasks = ['B3.01', 'B3.02', 'B3.03', 'B3.04', 'B3.05', 'B3.CR-013', 'B3.CR-014', 'B3.dnssec', ...dnssecTasks, 'B3.lists-cache', ...listsCacheTasks, ...zoneTasks, ...settingsTasks, ...appsRestoreTasks, ...dhcpTasks, ...usersTasks, ...adminAccountsTasks, ...clusterTasks, ...ssoLdapTasks, 'B3.OP-049', 'B3.OP-051', 'B3.OP-052'];
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

export async function writeJourney({ task, temporary, env, run, executable, vendors }: JourneyContext): Promise<string[]> {
  if (adminAccountsTasks.includes(task)) {
    await adminAccountsJourney({ task, temporary, env, run, executable, vendors });
    return [`native:${task}:write-behavior`];
  }
  if (usersTasks.includes(task)) {
    await usersJourney({ task, temporary, env, run, executable, vendors });
    if (task === 'B5.CR-010') await writeJourney({ task: 'B4.OP-085', temporary, env, run, executable, vendors });
    return [`native:${task}:write-behavior`];
  }
  const directory = join(temporary, 'writes');
  await mkdir(directory, { mode: 0o700 });
  const config = join(directory, 'config.json');
  const token = 'SYNTHETIC-write-token-alpha';
  const secret = 'SYNTHETIC-operation-"/+=secret';
  vendors.tokens.set('alpha', token);
  const profile = { origin: vendors.origins[0], auth: 'token', tokenKind: 'api', username: 'planner', token: { env: 'WRITE_TOKEN' }, caFile: vendors.caFile, tlsServerName: 'localhost' };
  let sequence = 0;
  const configure = async (operations: string[] = [], extra: Record<string, unknown> = {}) => writeFile(config, JSON.stringify({ version: 1,
    profiles: { alpha: { ...profile, writes: { allowWrites: operations.length > 0, operations }, ...extra } } }), { mode: 0o600 });
  await configure();
  const invoke = async (command: string, input: WriteInput, flags: string[] = [], extraEnv: NodeJS.ProcessEnv = {}) => {
    const file = join(directory, `input-${sequence++}.json`);
    await writeFile(file, JSON.stringify(input), { mode: 0o600 });
    const result = await run(executable, [...command.split(' '), '--input-file', file, '--config', config, '--json', ...flags],
      { env: { ...env, WRITE_TOKEN: token, OPERATION_SECRET: secret, ...extraEnv } });
    assert.equal(result.stderr, '', result.stderr);
    for (const canary of [token, secret]) for (const form of [canary, encodeURIComponent(canary), JSON.stringify(canary).slice(1, -1), Buffer.from(canary).toString('base64')]) assert.ok(!result.stdout.includes(form), result.stdout);
    return { ...result, value: JSON.parse(result.stdout) };
  };
  const success = async (...args: WriteArgs) => {
    const result = await invoke(...args);
    assert.equal(result.code, 0, `${args[0]} [${Object.keys(args[1].parameters).join(',')}]: ${result.stdout}`);
    return result.value;
  };
  const failure = async (code: string, ...args: WriteArgs) => {
    const result = await invoke(...args);
    assert.notEqual(result.code, 0, result.stdout);
    assert.equal(result.value.error.code, code, result.stdout);
    return result.value;
  };
  const execute = async (command: string, input: WriteInput, extraEnv: NodeJS.ProcessEnv = {}) => {
    const preview = await success(command, input, [], extraEnv);
    return await success(command, input, ['--execute', '--confirm', preview.preview.digest], extraEnv);
  };
  if (ssoLdapTasks.includes(task)) {
    await ssoLdapJourney({ task, env, run, executable, vendors, config, token, secret, configure, success, failure, execute });
    return [`native:${task}:write-behavior`];
  }
  if (clusterTasks.includes(task)) {
    await clusterJourney({ task, directory, env, run, executable, vendors, config, token, secret, configure, success, failure, execute });
    if (task === 'B5.03') {
      const transfer = join(temporary, 'cluster-transfer');
      await mkdir(transfer, { mode: 0o700 });
      await readJourney({ task: 'B2.OP-125', temporary: transfer, env, run, executable, vendors });
    }
    return [`native:${task}:write-behavior`];
  }
  if (appsRestoreTasks.includes(task)) {
    await appsRestoreJourney({ task, directory, env, run, executable, vendors, config, token, secret, configure, success, failure });
    return [`native:${task}:write-behavior`];
  }
  if (dhcpTasks.includes(task)) {
    await dhcpJourney({ task, directory, env, run, executable, vendors, config, token, configure, success, failure, execute, invoke });
    return [`native:${task}:write-behavior`];
  }
  if (settingsTasks.includes(task)) {
    await settingsJourney({ task, directory, env, run, executable, vendors, config, token, secret, configure, success, failure, execute });
    return [`native:${task}:write-behavior`];
  }
  if (task === 'B3.lists-cache' || listsCacheTasks.includes(task)) {
    for (const selected of task === 'B3.lists-cache' ? listsCacheTasks : [task]) {
      await listsCacheJourney({ task: selected, directory, env, run, executable, vendors, config, token, configure, success, failure, execute });
    }
    return [`native:${task}:write-behavior`];
  }
  if (task === 'B3.dnssec' || dnssecTasks.includes(task)) {
    for (const selected of task === 'B3.dnssec' ? dnssecTasks : [task]) {
      await dnssecJourney({ task: selected, directory, env, run, executable, vendors, config, token, secret, configure, success, failure });
    }
    return [`native:${task}:write-behavior`];
  }
  const add = { parameters: { zone: 'example.test', domain: 'www.example.test', type: 'A', ipAddress: '192.0.2.1', ttl: 0 } };
  const sent: Record<string, string>[] = [];
  let fault: string | undefined;
  vendors.responders.set('/api/zones/records/add', async (incoming, bytes) => {
    const data = Object.fromEntries(new URLSearchParams(bytes.toString()));
    sent.push(data);
    if (fault === 'drop') { incoming.socket.destroy(); return {}; }
    if (fault === 'handler') return { body: { status: 'error', errorMessage: `Cannot add record for ${token}` } };
    return { body: { status: 'ok', response: { record: data, proxyPassword: secret } } };
  });
  if (task === 'B3.01' || task === 'B3.CR-013') {
    const before = vendors.traces.length;
    const preview = await success('zone record add', add);
    assert.equal(preview.preview.permitted, false);
    assert.equal(vendors.traces.length, before, 'Preview must not dispatch');
    await failure('WRITE_DENIED', 'zone record add', add, ['--execute', '--confirm', preview.preview.digest]);
    await configure(['OP-049']);
    const allowed = await success('zone record add', add);
    for (const input of [
      { parameters: { ...add.parameters, domain: 'other.example.test' } },
      { parameters: { ...add.parameters, zone: 'other.test' } },
      { parameters: { ...add.parameters, node: 'secondary.example.test' } },
      { parameters: { ...add.parameters, ttl: 1 } },
    ]) await failure('CONFIRMATION_MISMATCH', 'zone record add', input, ['--execute', '--confirm', allowed.preview.digest]);
    await configure(['OP-049'], { username: 'other' });
    await failure('CONFIRMATION_MISMATCH', 'zone record add', add, ['--execute', '--confirm', allowed.preview.digest]);
    await configure(['OP-049'], { origin: vendors.origins[1] });
    await failure('CONFIRMATION_MISMATCH', 'zone record add', add, ['--execute', '--confirm', allowed.preview.digest]);
    await configure(['OP-049']);
    await failure('WRITE_DENIED', 'zone record add', add, ['--execute', '--confirm', allowed.preview.digest], { TECHNITIUM_AXI_READ_ONLY: 'true' });
    await failure('WRITE_DENIED', 'zone record update', { parameters: { ...add.parameters, newIpAddress: '192.0.2.2' } }, ['--execute', '--confirm', allowed.preview.digest]);
    for (const operation of ['*', 'OP-999', 'OP-077.resolve']) {
      await configure([operation]);
      await failure('CONFIG_INVALID', 'zone record add', add);
    }
    await configure(['OP-049']);
    assert.equal(sent.length, 0);
    const blockedJournal = join(directory, 'journal-parent');
    await writeFile(blockedJournal, 'regular file', { mode: 0o600 });
    await failure('JOURNAL_FAILED', 'zone record add', add, ['--execute', '--confirm', allowed.preview.digest], { TECHNITIUM_AXI_WRITE_LOG: join(blockedJournal, 'writes.log') });
    assert.equal(sent.length, 0, 'No dispatch on durable journal failure');
    const result = await success('zone record add', add, ['--execute', '--confirm', allowed.preview.digest]);
    assert.equal(result.operation, 'OP-049');
    const receipt = JSON.parse(await readFile(join(env.XDG_STATE_HOME, 'technitium-axi', 'writes.log.d', `${allowed.preview.digest}.json`), 'utf8'));
    assert.equal(receipt.state, 'completed');
    assert.equal(receipt.auditId, result.auditId);
    await failure('REPLAY_DENIED', 'zone record add', add, ['--execute', '--confirm', allowed.preview.digest]);
    assert.equal(sent.length, 1);
    await configure(['OP-019', 'OP-049', 'OP-052', 'OP-022']);
    let statistics = 5;
    let clears = 0;
    vendors.responders.set('/api/dashboard/stats/deleteAll', () => {
      statistics = 0;
      clears++;
      return { body: { status: 'ok' } };
    });
    const firstClear = await success('dashboard stats delete-all', { parameters: {} });
    await success('dashboard stats delete-all', { parameters: {} }, ['--execute', '--confirm', firstClear.preview.digest]);
    assert.equal(statistics, 0);
    statistics = 7;
    await failure('REPLAY_DENIED', 'dashboard stats delete-all', { parameters: {} }, ['--execute', '--confirm', firstClear.preview.digest]);
    assert.equal(statistics, 7);
    const nextClear = await success('dashboard stats delete-all', { parameters: {} });
    assert.notEqual(nextClear.preview.digest, firstClear.preview.digest);
    await success('dashboard stats delete-all', { parameters: {} }, ['--execute', '--confirm', nextClear.preview.digest]);
    assert.equal(statistics, 0);
    assert.equal(clears, 2);
    let recordExists = true;
    vendors.responders.set('/api/zones/records/delete', () => {
      assert.equal(recordExists, true);
      recordExists = false;
      return { body: { status: 'ok' } };
    });
    vendors.responders.set('/api/zones/records/add', () => {
      assert.equal(recordExists, false);
      recordExists = true;
      return { body: { status: 'ok' } };
    });
    const remove = { parameters: { zone: add.parameters.zone, domain: add.parameters.domain, type: 'A', ipAddress: add.parameters.ipAddress } };
    await execute('zone record delete', remove);
    await execute('zone record add', add);
    await execute('zone record delete', remove);
    await execute('zone record add', add);
    assert.equal(recordExists, true);
    await failure('USAGE', 'zone create', { parameters: { zone: 'example.test', type: 'Primary', domain: 'other.test' } });
    vendors.responders.set('/api/dnsClient/resolve', () => ({ body: { status: 'ok', response: { result: { Answer: [] }, rawResponses: [] } } }));
    await configure();
    const resolve = { parameters: { server: '192.0.2.53', domain: 'example.test', type: 'A' } };
    await execute('dns-client resolve', resolve);
    const importInput = { parameters: { ...resolve.parameters, import: true } };
    const importPreview = await success('dns-client resolve', importInput);
    await failure('WRITE_DENIED', 'dns-client resolve', importInput, ['--execute', '--confirm', importPreview.preview.digest]);
    const ldap = await success('admin ldap test', { parameters: {} });
    await failure('WRITE_DENIED', 'admin ldap test', { parameters: {} }, ['--execute', '--confirm', ldap.preview.digest]);
    const configureWrites = async (writes?: Record<string, unknown>) => writeFile(config, JSON.stringify({ version: 1,
      profiles: { alpha: { ...profile, ...(writes ? { writes } : {}) } } }), { mode: 0o600 });
    const hosted = { TECHNITIUM_AXI_HOSTED: '1', TECHNITIUM_AXI_READ_ONLY: 'false' };
    const update = { parameters: { ...add.parameters, newIpAddress: '192.0.2.2' } };
    for (const [writes, addAllowed, updateAllowed, hostedAllowed] of [
      [undefined, true, true, false], [{}, true, true, false], [{ allowWrites: true }, true, true, true],
      [{ operations: ['OP-049'] }, true, false, false], [{ allowWrites: true, operations: ['OP-049'] }, true, false, true],
      [{ allowWrites: false }, false, false, false], [{ allowWrites: true, operations: [] }, false, false, false],
    ] as const) {
      await configureWrites(writes);
      assert.equal((await success('zone record add', add)).preview.permitted, addAllowed, JSON.stringify(writes));
      assert.equal((await success('zone record update', update)).preview.permitted, updateAllowed, JSON.stringify(writes));
      assert.equal((await success('zone record add', add, [], hosted)).preview.permitted, hostedAllowed, `hosted ${JSON.stringify(writes)}`);
      assert.equal((await success('zone record add', add, [], { TECHNITIUM_AXI_READ_ONLY: 'true' })).preview.permitted, false);
    }
    await configureWrites();
    const hostedPreview = await success('zone record add', add, [], hosted);
    const tracesBeforeHosted = vendors.traces.length;
    await failure('WRITE_DENIED', 'zone record add', add, ['--execute', '--confirm', hostedPreview.preview.digest], hosted);
    assert.equal(vendors.traces.length, tracesBeforeHosted, 'A hosted run without a write setting sends nothing');
    await execute('zone record delete', remove);
    await execute('zone record add', add);
    const deleteResponder = vendors.responders.get('/api/zones/records/delete')!;
    vendors.responders.set('/api/zones/records/delete', () => ({ status: 403, body: { status: 'error', errorMessage: 'Access was denied.' } }));
    const deniedPreview = await success('zone record delete', remove);
    const denied = await failure('PERMISSION_DENIED', 'zone record delete', remove, ['--execute', '--confirm', deniedPreview.preview.digest]);
    assert.match(denied.error.message, /HTTP 403: Access was denied; audit ID/);
    await failure('REPLAY_DENIED', 'zone record delete', remove, ['--execute', '--confirm', deniedPreview.preview.digest]);
    await configureWrites({ allowWrites: true });
    const hostedDenied = await success('zone record delete', remove, [], hosted);
    const quiet = await failure('PERMISSION_DENIED', 'zone record delete', remove, ['--execute', '--confirm', hostedDenied.preview.digest], hosted);
    assert.match(quiet.error.message, /^Server refused the operation with HTTP 403; audit ID/, 'A hosted run without showSecrets prints no vendor text');
    await configureWrites();
    vendors.responders.set('/api/zones/records/delete', deleteResponder);
    assert.equal(recordExists, true, 'A refused write changed nothing');
    await configure();
  }
  if (task === 'B3.CR-014') {
    await configure(['OP-049'], { tokenKind: 'single-use' });
    await failure('USAGE', 'zone record add', { parameters: { ...add.parameters, unsupported: true } });
    assert.equal(sent.length, 0);
    for (const mode of ['drop', 'handler', 'ok']) {
      fault = mode;
      const input = { parameters: { ...add.parameters, comments: mode } };
      const preview = await success('zone record add', input);
      assert.equal(sent.length, mode === 'drop' ? 0 : mode === 'handler' ? 1 : 2);
      if (mode === 'ok') {
        const output = await success('zone record add', input, ['--execute', '--confirm', preview.preview.digest]);
        assert.equal(output.credential, 'consumed');
      } else if (mode === 'handler') {
        const output = await failure('UPSTREAM_ERROR', 'zone record add', input, ['--execute', '--confirm', preview.preview.digest]);
        assert.match(output.error.message, /Server refused the operation: Cannot add record for .*; audit ID [a-f0-9-]+; credential consumed$/);
        assert.ok(!output.error.message.includes(token), 'The error text must not reveal the credential');
        const receipt = JSON.parse(await readFile(join(env.XDG_STATE_HOME, 'technitium-axi', 'writes.log.d', `${preview.preview.digest}.json`), 'utf8'));
        assert.equal(receipt.state, 'failed', 'An explicit handler refusal is journaled as a refusal');
      } else {
        const output = await failure('OUTCOME_UNKNOWN', 'zone record add', input, ['--execute', '--confirm', preview.preview.digest]);
        assert.match(output.error.message, /consumed-or-uncertain/);
      }
      await failure('REPLAY_DENIED', 'zone record add', input, ['--execute', '--confirm', preview.preview.digest]);
    }
    assert.equal(sent.length, 3, 'Each dispatched credential is used exactly once without retry');
    // The vendor adds the record before the reverse-pointer step, so a refusal of a pointer-bearing add may be partial.
    await configure(['OP-049']);
    fault = 'handler';
    const pointer = { parameters: { ...add.parameters, ptr: true, createPtrZone: true } };
    const pointerPreview = await success('zone record add', pointer);
    assert.deepEqual(pointerPreview.preview.sideEffects, ['Adds or updates the matching PTR record for the address', 'Creates the reverse zone when it does not exist']);
    await failure('USAGE', 'zone record add', pointer, ['--execute']);
    await failure('OUTCOME_UNKNOWN', 'zone record add', pointer, ['--execute', '--confirm', pointerPreview.preview.digest]);
  }
  if (task === 'B3.03') {
    const replacements = [
      { command: 'zone options set', grant: 'OP-032', target: { zone: 'example.test' }, field: 'notifyNameServers', get: '/api/zones/options/get', set: '/api/zones/options/set' },
      { command: 'settings set', grant: 'OP-080', target: {}, field: 'blockListUrls', get: '/api/settings/get', set: '/api/settings/set' },
      { command: 'admin group set', grant: 'OP-109', target: { group: 'Operators' }, field: 'members', get: '/api/admin/groups/get', set: '/api/admin/groups/set' },
    ];
    for (const row of replacements) {
      await configure([row.grant]);
      let state = ['a'];
      let setters = 0;
      let drop = false;
      vendors.responders.set(row.get, () => ({ body: { status: 'ok', response: { [row.field]: state, untouched: 'keep' } } }));
      vendors.responders.set(row.set, (incoming, bytes) => {
        setters++;
        const form = new URLSearchParams(bytes.toString());
        assert.deepEqual([...form.keys()].sort(), [...Object.keys(row.target), row.field].sort());
        state = form.get(row.field)!.split(',');
        if (drop) { incoming.socket.destroy(); return {}; }
        return { body: { status: 'ok' } };
      });
      const input = { parameters: { ...row.target, [row.field]: ['a', 'c'] }, baseline: { [row.field]: ['a'] } };
      const preview = await success(row.command, input);
      assert.match(preview.preview.concurrency, /single-writer/);
      state = ['a', 'b'];
      await failure('CONFLICT', row.command, input, ['--execute', '--confirm', preview.preview.digest]);
      assert.equal(setters, 0);
      assert.deepEqual(state, ['a', 'b']);
      state = ['a'];
      await success(row.command, input, ['--execute', '--confirm', preview.preview.digest]);
      assert.deepEqual(state, ['a', 'c']);
      const lost = { parameters: { ...row.target, [row.field]: ['a', 'c', 'd'] }, baseline: { [row.field]: ['a', 'c'] } };
      const lostPreview = await success(row.command, lost);
      drop = true;
      const unknown = await failure('OUTCOME_UNKNOWN', row.command, lost, ['--execute', '--confirm', lostPreview.preview.digest]);
      const auditId = unknown.error.message.match(/audit ID ([a-f0-9-]+)/)[1];
      const reconciled = await success(row.command, lost, ['--confirm', lostPreview.preview.digest, '--reconcile', auditId]);
      assert.equal(reconciled.auditId, auditId);
      assert.equal(reconciled.status, 'reconciled');
      assert.equal(setters, 2, 'Reconciliation never replays a setter');
      state = ['partial'];
      await failure('OUTCOME_UNKNOWN', row.command, lost, ['--confirm', lostPreview.preview.digest, '--reconcile', auditId]);
    }
    const proxy = { type: 'Http', address: 'proxy.example.test', port: 8080, username: 'operator', password: secret, bypass: ['old.test'] };
    const mappings: {
      command: string; grant: string; get: string; set: string;
      target: { zone?: string; group?: string };
      before: Record<string, unknown>; baseline: Record<string, unknown>; parameters: Record<string, unknown>;
      after: Record<string, unknown>; form: Record<string, string>; diverged?: Record<string, unknown>;
    }[] = [
      ...[
        { group: 'Administrators', members: [], after: ['planner'] },
        { group: 'ADMINISTRATORS', members: ['BOB'], after: ['bob', 'planner'] },
        { group: 'Administrators', members: ['PLANNER', 'bob'], after: ['bob', 'planner'] },
      ].map(row => ({ command: 'admin group set', grant: 'OP-109', get: '/api/admin/groups/get', set: '/api/admin/groups/set', target: { group: row.group },
        before: { name: row.group, members: ['old', 'planner'] }, baseline: { members: ['old', 'planner'] }, parameters: { members: row.members },
        after: { name: row.group, members: row.after }, form: { members: row.members.join(',') } })),
      { command: 'admin group set', grant: 'OP-109', get: '/api/admin/groups/get', set: '/api/admin/groups/set', target: { group: 'Operators' },
        before: { name: 'Operators', members: ['old'] }, baseline: { members: ['OLD'] }, parameters: { members: ['BOB', 'alice'] },
        after: { name: 'Operators', members: ['alice', 'bob'] }, form: { members: 'BOB,alice' } },
      { command: 'zone options set', grant: 'OP-032', get: '/api/zones/options/get', set: '/api/zones/options/set', target: { zone: 'catalog.test' },
        before: { notifyNameServers: ['fe80::1%3'], notifySecondaryCatalogsNameServers: [] },
        baseline: { notifyNameServers: ['FE80:0:0:0:0:0:0:1%3'], notifySecondaryCatalogsNameServers: [] },
        parameters: { notifyNameServers: ['FE80:0:0:0:0:0:0:2%3'], notifySecondaryCatalogsNameServers: ['FE80:0:0:0:0:0:0:2%4'] },
        after: { notifyNameServers: ['fe80::2%3'], notifySecondaryCatalogsNameServers: ['fe80::2%4'] },
        form: { notifyNameServers: 'FE80:0:0:0:0:0:0:2%3', notifySecondaryCatalogsNameServers: 'FE80:0:0:0:0:0:0:2%4' },
        diverged: { notifySecondaryCatalogsNameServers: ['fe80::2%3'] } },
      ...[
        { field: 'zoneTransferTsigKeyNames', before: [], input: ['KEY.', 'other', 'key'], after: ['key', 'other'] },
        { field: 'notifyNameServers', before: [], input: ['2001:0db8:0:0:0:0:0:1'], after: ['2001:db8::1'] },
        { field: 'updateNetworkACL', before: [], input: ['192.0.2.9/24', '!2001:db8::1234/64', '192.0.2.1/32', '!FE80:0:0:0:0:0:0:1%3/128'],
          after: ['192.0.2.0/24', '!2001:db8::/64', '192.0.2.1', '!fe80::1%3'] },
        { field: 'primaryZoneTransferProtocol', before: 'Tls', input: 'tcp', after: 'Tcp' },
        { field: 'catalog', before: null, input: 'CATALOG.Test.', after: 'catalog.test' },
        { field: 'updateSecurityPolicies', before: [], input: 'KEY.|Example.Test.|TXT|key|example.test|A',
          after: [{ tsigKeyName: 'key', domain: 'example.test', allowedTypes: ['TXT', 'A'] }] },
      ].map(row => ({ command: 'zone options set', grant: 'OP-032', get: '/api/zones/options/get', set: '/api/zones/options/set', target: { zone: 'example.test' },
        before: { [row.field]: row.before }, baseline: { [row.field]: row.before }, parameters: { [row.field]: row.input },
        after: { [row.field]: row.after }, form: { [row.field]: Array.isArray(row.input) ? row.input.join(',') : row.input } })),
      { command: 'settings set', grant: 'OP-080', get: '/api/settings/get', set: '/api/settings/set', target: {},
        before: { blockListUrls: null }, baseline: { blockListUrls: null }, parameters: { blockListUrls: ['https://block.example.test/list'] },
        after: { blockListUrls: ['https://block.example.test/list'] }, form: { blockListUrls: 'https://block.example.test/list' } },
      { command: 'settings set', grant: 'OP-080', get: '/api/settings/get', set: '/api/settings/set', target: {},
        before: { forwarders: null, forwarderProtocol: 'Udp' }, baseline: { forwarders: null }, parameters: { forwarders: ['192.0.2.53'] },
        after: { forwarders: ['192.0.2.53'], forwarderProtocol: 'Udp' }, form: { forwarders: '192.0.2.53', forwarderProtocol: 'Udp' } },
      { command: 'settings set', grant: 'OP-080', get: '/api/settings/get', set: '/api/settings/set', target: {},
        before: { forwarders: ['old.example.test'], forwarderProtocol: 'Tls' }, baseline: { forwarders: ['old.example.test'] }, parameters: { forwarders: ['new.example.test'] },
        after: { forwarders: ['new.example.test'], forwarderProtocol: 'Tls' }, form: { forwarders: 'new.example.test', forwarderProtocol: 'Tls' } },
      { command: 'settings set', grant: 'OP-080', get: '/api/settings/get', set: '/api/settings/set', target: {},
        before: { forwarders: ['old.example.test'], forwarderProtocol: 'Tls' }, baseline: { forwarders: ['old.example.test'] }, parameters: { forwarders: [] },
        after: { forwarders: null, forwarderProtocol: 'Udp' }, form: { forwarders: '', forwarderProtocol: 'Tls' } },
      { command: 'settings set', grant: 'OP-080', get: '/api/settings/get', set: '/api/settings/set', target: {},
        before: { proxy }, baseline: { proxyBypass: ['old.test'] }, parameters: { proxyBypass: ['new.test'] },
        after: { proxy: { ...proxy, bypass: ['new.test'] } },
        form: { proxyBypass: 'new.test', proxyType: 'Http', proxyAddress: 'proxy.example.test', proxyPort: '8080', proxyUsername: 'operator', proxyPassword: secret } },
      { command: 'zone options set', grant: 'OP-032', get: '/api/zones/options/get', set: '/api/zones/options/set', target: { zone: 'example.test' },
        before: { catalog: null }, baseline: { catalog: null }, parameters: { catalog: 'catalog.test' }, after: { catalog: 'catalog.test' }, form: { catalog: 'catalog.test' } },
      { command: 'zone options set', grant: 'OP-032', get: '/api/zones/options/get', set: '/api/zones/options/set', target: { zone: 'example.test' },
        before: { catalog: 'catalog.test' }, baseline: { catalog: 'catalog.test' }, parameters: { catalog: '' }, after: { catalog: null }, form: { catalog: '' } },
      { command: 'zone options set', grant: 'OP-032', get: '/api/zones/options/get', set: '/api/zones/options/set', target: { zone: 'example.test' },
        before: { primaryZoneTransferTsigKeyName: null }, baseline: { primaryZoneTransferTsigKeyName: null }, parameters: { primaryZoneTransferTsigKeyName: 'key' },
        after: { primaryZoneTransferTsigKeyName: 'key' }, form: { primaryZoneTransferTsigKeyName: 'key' } },
      { command: 'zone options set', grant: 'OP-032', get: '/api/zones/options/get', set: '/api/zones/options/set', target: { zone: 'example.test' },
        before: { primaryZoneTransferTsigKeyName: 'key' }, baseline: { primaryZoneTransferTsigKeyName: 'key' }, parameters: { primaryZoneTransferTsigKeyName: '' },
        after: { primaryZoneTransferTsigKeyName: null }, form: { primaryZoneTransferTsigKeyName: '' } },
      { command: 'zone options set', grant: 'OP-032', get: '/api/zones/options/get', set: '/api/zones/options/set', target: { zone: 'example.test' },
        before: { updateSecurityPolicies: [] }, baseline: { updateSecurityPolicies: [] }, parameters: { updateSecurityPolicies: 'KEY.|Example.Test.|TXT,A' },
        after: { updateSecurityPolicies: [{ tsigKeyName: 'key', domain: 'example.test', allowedTypes: ['A', 'TXT'] }] }, form: { updateSecurityPolicies: 'KEY.|Example.Test.|TXT,A' } },
      { command: 'zone options set', grant: 'OP-032', get: '/api/zones/options/get', set: '/api/zones/options/set', target: { zone: 'example.test' },
        before: { updateSecurityPolicies: [{ tsigKeyName: 'key', domain: 'example.test', allowedTypes: ['A', 'TXT'] }] },
        baseline: { updateSecurityPolicies: [{ tsigKeyName: 'key', domain: 'example.test', allowedTypes: ['A', 'TXT'] }] }, parameters: { updateSecurityPolicies: '' },
        after: { updateSecurityPolicies: [] }, form: { updateSecurityPolicies: '' } },
      { command: 'admin group set', grant: 'OP-109', get: '/api/admin/groups/get', set: '/api/admin/groups/set', target: { group: 'Operators' },
        before: { name: 'Operators', members: ['old'] }, baseline: { members: ['old'] }, parameters: { members: ['Bob', 'alice'] },
        after: { name: 'Operators', members: ['alice', 'bob'] }, form: { members: 'Bob,alice' } },
      { command: 'admin group set', grant: 'OP-109', get: '/api/admin/groups/get', set: '/api/admin/groups/set', target: { group: 'Operators' },
        before: { name: 'Operators', members: ['old'] }, baseline: { newGroup: 'Operators', members: ['old'] }, parameters: { newGroup: 'Renamed', members: ['new'] },
        after: { name: 'Renamed', members: ['new'] }, form: { newGroup: 'Renamed', members: 'new' } },
    ];
    for (const row of mappings) {
      await configure([row.grant], row.target.group?.toLowerCase() === 'administrators' ? { username: 'not-the-authenticated-caller' } : {});
      let state = row.before;
      let setters = 0;
      let drop = false;
      vendors.responders.set(row.get, (_incoming, bytes) => {
        const target = Object.fromEntries(new URLSearchParams(bytes.toString()));
        assert.deepEqual(target, row.grant === 'OP-109' ? { group: state.name } : row.target);
        return { body: { status: 'ok', response: state } };
      });
      vendors.responders.set(row.set, (incoming, bytes) => {
        assert.deepEqual(Object.fromEntries(new URLSearchParams(bytes.toString())), { ...row.target, ...row.form });
        setters++;
        state = row.after;
        if (drop) { incoming.socket.destroy(); return {}; }
        return { body: { status: 'ok' } };
      });
      const input = { parameters: { ...row.target, ...row.parameters }, baseline: row.baseline };
      await execute(row.command, input);
      assert.deepEqual(state, row.after);
      state = row.before;
      drop = true;
      const preview = await success(row.command, input);
      const unknown = await failure('OUTCOME_UNKNOWN', row.command, input, ['--execute', '--confirm', preview.preview.digest]);
      const auditId = unknown.error.message.match(/audit ID ([a-f0-9-]+)/)[1];
      await success(row.command, input, ['--confirm', preview.preview.digest, '--reconcile', auditId]);
      assert.equal(setters, 2);
      if (row.diverged) {
        state = { ...state, ...row.diverged };
        await failure('OUTCOME_UNKNOWN', row.command, input, ['--confirm', preview.preview.digest, '--reconcile', auditId]);
      }
      if (row.target.group?.toLowerCase() === 'administrators') {
        state = { ...state, members: (state.members as string[]).filter(member => member !== 'planner') };
        await failure('OUTCOME_UNKNOWN', row.command, input, ['--confirm', preview.preview.digest, '--reconcile', auditId]);
      }
      if (row.after.forwarderProtocol === 'Tls') {
        state = { ...state, forwarderProtocol: 'Udp' };
        await failure('OUTCOME_UNKNOWN', row.command, input, ['--confirm', preview.preview.digest, '--reconcile', auditId]);
      }
      if (row.after.proxy) {
        state = { proxy: { ...(state.proxy as Record<string, unknown>), address: 'changed.test' } };
        await failure('OUTCOME_UNKNOWN', row.command, input, ['--confirm', preview.preview.digest, '--reconcile', auditId]);
      }
    }
    const journal = join(env.XDG_STATE_HOME, 'technitium-axi', 'writes.log.d');
    for (const file of await readdir(journal)) assert.ok(!(await readFile(join(journal, file), 'utf8')).includes(secret));
  }
  if (task === 'B3.04') {
    const upload = join(directory, 'zone.txt');
    const bytes = Buffer.from('$ORIGIN example.test.\nwww 60 IN TXT "héllo"\n');
    await writeFile(upload, bytes, { mode: 0o600 });
    const requests: (string | null)[] = [];
    for (const [command, grant, path, parameters] of [
      ['zone create', 'OP-022', '/api/zones/create', { zone: 'example.test', type: 'Primary' }],
      ['zone import', 'OP-023', '/api/zones/import', { zone: 'example.test', overwrite: false }],
    ] satisfies [string, string, string, Record<string, unknown>][]) {
      await configure([grant!]);
      vendors.responders.set(path!, (incoming, body) => {
        const query = new URL(incoming.url!, 'https://fixture.test').searchParams;
        assert.deepEqual(Object.fromEntries(query), Object.fromEntries(Object.entries(parameters).map(([key, value]) => [key, String(value)])));
        const boundary = incoming.headers['content-type']!.split('boundary=')[1];
        const prefix = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="zone.txt"\r\nContent-Type: text/plain\r\n\r\n`);
        const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
        assert.deepEqual(body.subarray(0, prefix.length), prefix);
        assert.deepEqual(body.subarray(prefix.length, -suffix.length), bytes);
        assert.deepEqual(body.subarray(-suffix.length), suffix);
        requests.push(query.get('zone'));
        return { body: { status: 'ok' } };
      });
      const input = { parameters, upload: { file: upload } };
      const preview = await success(command!, input);
      assert.equal(preview.preview.upload.sha256, hash(bytes));
      await writeFile(upload, 'changed');
      await failure('CONFIRMATION_MISMATCH', command!, input, ['--execute', '--confirm', preview.preview.digest]);
      await writeFile(upload, bytes);
      await success(command!, input, ['--execute', '--confirm', preview.preview.digest]);
      const link = join(directory, `upload-${grant}.link`);
      await symlink(upload, link);
      await failure('CONFIG_INSECURE', command!, { parameters, upload: { file: link } });
    }
    assert.deepEqual(requests, ['example.test', 'example.test']);
    await writeFile(upload, Buffer.alloc(16 * 1024 * 1024 + 1));
    await failure('INPUT_LIMIT', 'zone import', { parameters: { zone: 'example.test' }, upload: { file: upload } });
  }
  if (task === 'B3.05') {
    await configure(['OP-035', 'OP-049']);
    const pem = join(directory, 'private-key.pem');
    const pemBytes = '-----BEGIN PRIVATE KEY-----\nSYNTHETIC-not-a-real-key\n-----END PRIVATE KEY-----\n';
    await writeFile(pem, pemBytes, { mode: 0o600 });
    let signCount = 0;
    vendors.responders.set('/api/zones/dnssec/sign', (_incoming, bytes) => {
      const form = new URLSearchParams(bytes.toString());
      assert.equal(form.get('pemKskPrivateKey'), pemBytes);
      assert.equal(form.get('pemZskPrivateKey'), pemBytes);
      signCount++;
      return { body: { status: 'ok' } };
    });
    const sign = { parameters: { zone: 'example.test', algorithm: 'RSA', pemKskPrivateKey: { file: pem }, pemZskPrivateKey: { file: pem } } };
    const preview = await success('zone dnssec sign', sign);
    await writeFile(pem, `${pemBytes}changed`);
    await failure('CONFIRMATION_MISMATCH', 'zone dnssec sign', sign, ['--execute', '--confirm', preview.preview.digest]);
    await writeFile(pem, pemBytes);
    await success('zone dnssec sign', sign, ['--execute', '--confirm', preview.preview.digest]);
    assert.equal(signCount, 1);
    const fwd = { parameters: { zone: 'example.test', domain: 'www.example.test', type: 'FWD', protocol: 'Udp', forwarder: '192.0.2.53', proxyPassword: { env: 'OPERATION_SECRET' } } };
    const result = join(directory, 'fwd-result.json');
    const fwdPreview = await success('zone record add', fwd);
    await failure('CONFIRMATION_MISMATCH', 'zone record add', fwd, ['--execute', '--confirm', fwdPreview.preview.digest], { OPERATION_SECRET: 'different-revision' });
    await success('zone record add', fwd, ['--execute', '--confirm', fwdPreview.preview.digest, '--result-file', result]);
    assert.equal(sent[0]!.proxyPassword, secret);
    assert.equal(JSON.parse(await readFile(result, 'utf8')).response.proxyPassword, secret);
    await failure('USAGE', 'zone record add', { parameters: { ...fwd.parameters, proxyPassword: secret } });
    await chmod(pem, 0o644);
    await failure('CONFIG_INSECURE', 'zone dnssec sign', sign);
    const journal = join(env.XDG_STATE_HOME, 'technitium-axi', 'writes.log.d');
    for (const file of await readdir(journal)) {
      const contents = await readFile(join(journal, file), 'utf8');
      for (const canary of [token, secret, pemBytes, encodeURIComponent(secret), Buffer.from(secret).toString('base64')]) assert.ok(!contents.includes(canary));
    }
  }
  if (zoneTasks.includes(task)) await zoneJourney({ task, directory, env, run, executable, vendors, config, token, secret, configure, success, failure, execute });
  if (['B3.02', 'B3.OP-049', 'B3.OP-051', 'B3.OP-052'].includes(task)) {
    await configure(['OP-049', 'OP-051', 'OP-052']);
    const numericTypes: Record<string, string> = { A: '1', SOA: '6', TXT: '16', DNAME: '39', ANAME: '65280', FWD: '65281', APP: '65282' };
    const rows = matrix.rows.flatMap(row => numericTypes[row.type] ? [row, { ...row, inputType: numericTypes[row.type] }] : [row]);
    const workers = Math.min(innerConcurrency(), rows.length);
    await runWorkers(workers, async (worker, aborted) => {
      const workerDir = join(directory, `records-worker-${worker}`);
      const workerStateDir = join(workerDir, 'state');
      await mkdir(workerStateDir, { recursive: true, mode: 0o700 });
      const workerVendors = await fakeVendors(workerDir);
      try {
        workerVendors.tokens.set('alpha', token);
        const workerConfig = join(workerDir, 'config.json');
        await writeFile(workerConfig, JSON.stringify({ version: 1, profiles: { alpha: {
          ...profile, origin: workerVendors.origins[0], caFile: workerVendors.caFile,
          writes: { allowWrites: true, operations: ['OP-049', 'OP-051', 'OP-052'] },
        } } }), { mode: 0o600 });
        let seq = 0;
        const workerEnv = { ...env, XDG_STATE_HOME: workerStateDir, LOCALAPPDATA: workerStateDir, WRITE_TOKEN: token, OPERATION_SECRET: secret };
        const workerInvoke = async (command: string, input: WriteInput, flags: string[] = []) => {
          const file = join(workerDir, `input-${seq++}.json`);
          await writeFile(file, JSON.stringify(input), { mode: 0o600 });
          const result = await run(executable, [...command.split(' '), '--input-file', file, '--config', workerConfig, '--json', ...flags], { env: workerEnv });
          assert.equal(result.stderr, '', result.stderr);
          for (const canary of [token, secret]) for (const form of [canary, encodeURIComponent(canary), JSON.stringify(canary).slice(1, -1), Buffer.from(canary).toString('base64')]) assert.ok(!result.stdout.includes(form), result.stdout);
          return { ...result, value: JSON.parse(result.stdout) };
        };
        const workerSuccess = async (command: string, input: WriteInput, flags: string[] = []) => {
          const result = await workerInvoke(command, input, flags);
          assert.equal(result.code, 0, `${command} [${Object.keys(input.parameters).join(',')}]: ${result.stdout}`);
          return result.value;
        };
        const workerFailure = async (code: string, command: string, input: WriteInput, flags: string[] = []) => {
          const result = await workerInvoke(command, input, flags);
          assert.notEqual(result.code, 0, result.stdout);
          assert.equal(result.value.error.code, code, result.stdout);
          return result.value;
        };
        const workerExecute = async (command: string, input: WriteInput) => {
          const preview = await workerSuccess(command, input);
          return await workerSuccess(command, input, ['--execute', '--confirm', preview.preview.digest]);
        };
        for (let i = worker; i < rows.length; i += workers) {
          if (aborted()) break;
          const row = rows[i]!;
          let records: FixtureRecord[] = [];
          let related: FixtureRecord[] = [];
          const owner = row.updateOnly ? 'example.test' : 'www.example.test';
          const keep = { name: 'keep.example.test', type: 'TXT', ttl: 60, rData: { text: 'keep' } };
          const firstKey = Object.keys(row.data)[0]!;
          const siblingData = { ...row.data, [firstKey]: row.sibling ?? (typeof row.data[firstKey!] === 'number' ? (row.data[firstKey!] as number) + 1 : `sibling.${row.data[firstKey!]}`) };
          const comparison = { name: row.updateOnly ? 'keep.test' : row.singleton ? 'other.example.test' : owner, type: row.type, ttl: 60, rData: siblingData };
          records = [keep, comparison];
          const params = { zone: 'example.test', domain: owner, type: row.type, ttl: 60, ...row.data, ...row.addOptions };
          const recordInput = (parameters: Record<string, unknown>) => ({ parameters: { ...parameters, type: row.inputType ?? row.type } });
          const dataKeys = Object.keys(row.data);
          const select = (p: Record<string, string>) => records.findIndex(record => record.name === p.domain && record.type === p.type &&
            (row.singleton || dataKeys.every(key => String(record.rData[key]) === p[key])));
          workerVendors.responders.set('/api/zones/records/add', (_incoming, bytes) => {
            const p = Object.fromEntries(new URLSearchParams(bytes.toString()));
            const expected = row.singleton && p.overwrite === 'true' ? { ...params, ...row.updated } : params;
            for (const [key, value] of Object.entries(expected)) assert.equal(p[key], String((value as { env?: string })?.env ? secret : Array.isArray(value) ? value.join(',') : value), `${row.type} add ${key}`);
            if (row.singleton && select(p) >= 0 && p.overwrite !== 'true') return { body: { status: 'error' } };
            if (row.singleton && select(p) >= 0) records.splice(select(p), 1);
            records.push({ name: p.domain!, type: p.type!, ttl: Number(p.ttl), rData: { ...(row.singleton && p.overwrite === 'true' ? row.updated : row.data) } });
            if (row.related && p.ptr === 'true' && p.updateSvcbHints === 'true') related = row.related.add;
            return { body: { status: 'ok' } };
          });
          workerVendors.responders.set('/api/zones/records/update', (_incoming, bytes) => {
            const p = Object.fromEntries(new URLSearchParams(bytes.toString()));
            for (const [key, value] of Object.entries(row.updateOptions ?? {})) assert.equal(p[key], String((value as { env?: string })?.env ? secret : Array.isArray(value) ? value.join(',') : value), `${row.type} update ${key}`);
            assert.deepEqual(Object.fromEntries(Object.entries(row.replacement).map(([key]) => [key, p[key]])), Object.fromEntries(Object.entries(row.replacement).map(([key, value]) => [key, String(value)])));
            const index = select(p);
            assert.ok(index >= 0, 'Exact record selector must preserve siblings');
            records[index] = { name: (p.newDomain ?? p.domain)!, type: row.type, ttl: Number(p.ttl), rData: row.updated };
            if (row.related && p.ptr === 'true' && p.updateSvcbHints === 'true') related = row.related.update;
            return { body: { status: 'ok' } };
          });
          workerVendors.responders.set('/api/zones/records/delete', (_incoming, bytes) => {
            const p = Object.fromEntries(new URLSearchParams(bytes.toString()));
            const index = records.findIndex(record => record.name === p.domain && record.type === p.type &&
              (row.singleton || Object.entries(record.rData).every(([key, value]) => String(value) === p[key])));
            assert.ok(index >= 0);
            records.splice(index, 1);
            return { body: { status: 'ok' } };
          });
          workerVendors.responders.set('/api/zones/records/get', () => ({ body: { status: 'ok', response: { zone: { name: 'example.test', type: 'Primary' }, records: serverRecords([...records, ...related]) } } }));
          const readback = async (expected: FixtureRecord[], expectedRelated: FixtureRecord[] = []) => {
            const result = join(workerDir, `records-${seq++}.json`);
            const read = await run(executable, ['zone', 'record', 'get', '--domain', 'example.test', '--zone', 'example.test', '--list-zone', 'true', '--config', workerConfig, '--result-file', result, '--json'], { env: workerEnv });
            assert.equal(read.code, 0, read.stdout + read.stderr);
            assert.deepEqual(JSON.parse(await readFile(result, 'utf8')).response.records, serverRecords([...expected, ...expectedRelated]));
            // The tool's own projection must carry every rData field the server reported for this record type.
            const projected = JSON.parse(read.stdout);
            assert.deepEqual(projected.response.records.map(({ name, type, ttl, rData }: FixtureRecord) => ({ name, type, ttl, rData })), serverRecords([...expected, ...expectedRelated]));
            assert.equal(projected.output.complete, true);
          };
          const first = { name: owner, type: row.type, ttl: 60, rData: row.data };
          if (row.updateOnly) {
            records.push(first);
            await workerFailure('USAGE', 'zone record add', recordInput(params));
          } else await workerExecute('zone record add', recordInput(params));
          await readback([keep, comparison, first], row.related!?.add);
          if (row.singleton && !row.updateOnly) {
            const duplicate = recordInput({ ...params, overwrite: false });
            await workerFailure('UPSTREAM_ERROR', 'zone record add', duplicate, ['--execute', '--confirm', (await workerSuccess('zone record add', duplicate)).preview.digest]);
            await readback([keep, comparison, first]);
            await workerExecute('zone record add', recordInput({ ...params, ...row.updated, overwrite: true }));
            await readback([keep, comparison, { ...first, rData: row.updated }]);
          }
          const update: Record<string, unknown> = { ...params, ...row.replacement, ...row.updateOptions, ttl: 0 };
          delete update.overwrite;
          if (row.singleton) for (const key of dataKeys) if (!Object.hasOwn(row.replacement, key)) delete update[key];
          await workerExecute('zone record update', recordInput(update));
          const rData = row.updated;
          const updated = { name: (update.newDomain as string | undefined) ?? owner, type: row.type, ttl: 0, rData };
          await readback([keep, comparison, updated], row.related!?.update);
          const remove = { zone: 'example.test', domain: updated.name, type: row.type, ...(row.singleton ? {} : rData) };
          if (row.updateOnly) await workerFailure('USAGE', 'zone record delete', recordInput(remove));
          else {
            // The server deletes owner-and-type singletons without comparing a value, so a value selector must be refused.
            if (row.singleton) await workerFailure('USAGE', 'zone record delete', recordInput({ ...remove, ...rData }));
            await workerExecute('zone record delete', recordInput(remove));
            await readback([keep, comparison], row.related!?.update);
          }
          await workerFailure('USAGE', 'zone record add', { parameters: { ...params, unexpected: true } });
        }
      } finally {
        vendors.traces.push(...workerVendors.traces);
        await workerVendors.close();
      }
    });
    const original = { name: 'alias.example.test', type: 'CNAME', ttl: 60, rData: { cname: 'target.test' } };
    let remaining = [original];
    vendors.responders.set('/api/zones/records/update', (_incoming, bytes) => {
      const p = Object.fromEntries(new URLSearchParams(bytes.toString()));
      if (p.newDomain !== p.domain) remaining = [];
      return { body: { status: 'error', errorMessage: 'Cannot set CNAME record' } };
    });
    vendors.responders.set('/api/zones/records/get', () => ({ body: { status: 'ok', response: { zone: { name: 'example.test', type: 'Primary' }, records: serverRecords(remaining) } } }));
    for (const [newDomain, code, state, expected] of [
      [original.name, 'UPSTREAM_ERROR', 'failed', [original]],
      ['example.test', 'OUTCOME_UNKNOWN', 'intent', []],
    ] satisfies [string, string, string, typeof remaining][]) {
      remaining = [original];
      const input = { parameters: { zone: 'example.test', domain: original.name, type: 'CNAME', cname: 'target.test', newDomain } };
      const preview = await success('zone record update', input);
      await failure(code!, 'zone record update', input, ['--execute', '--confirm', preview.preview.digest]);
      const resultFile = join(directory, `rename-readback-${sequence++}.json`);
      const read = await run(executable, ['zone', 'record', 'get', '--zone', 'example.test', '--domain', 'example.test', '--list-zone', 'true', '--config', config, '--result-file', resultFile, '--json'], { env: { ...env, WRITE_TOKEN: token } });
      assert.equal(read.code, 0, read.stdout + read.stderr);
      assert.deepEqual(JSON.parse(await readFile(resultFile, 'utf8')).response.records, serverRecords(expected!));
      const receipt = JSON.parse(await readFile(join(env.XDG_STATE_HOME, 'technitium-axi', 'writes.log.d', `${preview.preview.digest}.json`), 'utf8'));
      assert.equal(receipt.state, state);
      await failure('REPLAY_DENIED', 'zone record update', input, ['--execute', '--confirm', preview.preview.digest]);
    }
    const before = vendors.traces.length;
    for (const action of ['add', 'update', 'delete']) {
      for (const type of ['HINFO', '13', 'RRSIG', '46', 'DNSKEY', '48']) {
        await failure('USAGE', `zone record ${action}`, { parameters: { zone: 'example.test', domain: 'www.example.test', type, rdata: '00' } });
      }
    }
    await failure('USAGE', 'zone record update', { parameters: { zone: 'example.test', domain: 'www.example.test', type: '6', rdata: '00' } });
    assert.equal(vendors.traces.length, before, 'Unsupported record paths must not dispatch');
    await failure('USAGE', 'zone record add', { parameters: { ...add.parameters, ipAddress: null } });
    const badInteger = await failure('USAGE', 'zone record add', { parameters: { zone: 'example.test', domain: 'www.example.test', type: 'DS', keyTag: 1, algorithm: 13, digestType: 'SHA256', digest: '00' } });
    assert.match(badInteger.error.message, /^digestType must be an integer/);
    await failure('USAGE', 'zone record add', { parameters: { zone: 'example.test', domain: 'www.example.test', type: 'TXT', text: '', characterStringsBase64: '' } });
  }
  return [`native:${task}:write-behavior`];
}
