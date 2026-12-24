import assert from 'node:assert/strict';
import type { JourneyContext, DiscoveryOutput } from './journey-types.ts';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { decode } from '@toon-format/toon';
import { readJourney } from './read-journey.ts';

interface ArtiumContext extends Omit<JourneyContext, 'vendors' | 'executable'> {
  vendors?: JourneyContext['vendors'] | undefined; sha256: string; packageRoot: string;
  origins?: string[] | undefined; identityTask: boolean; readTask: boolean; signal: AbortSignal;
}

const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

export async function artiumJourney({ temporary, sha256, env, run, packageRoot, origins, vendors, task, identityTask, readTask, signal }: ArtiumContext): Promise<string[]> {
  const protectedTask = identityTask || readTask;
  const root = process.env.ARTIUM_FIXTURE_ROOT;
  const manifestPath = process.env.ARTIUM_FIXTURE_MANIFEST;
  assert.ok(root && manifestPath, 'Set ARTIUM_FIXTURE_ROOT and ARTIUM_FIXTURE_MANIFEST to the prepared local admission fixture');
  const fixture = JSON.parse(await readFile(new URL('../tests/fixtures/host-contract.json', import.meta.url), 'utf8'));
  const manifestBytes = await readFile(manifestPath);
  assert.equal(hash(manifestBytes), fixture.source.manifestSha256, 'Unreviewed fixture manifest');
  const manifest = JSON.parse(manifestBytes.toString());
  assert.equal(manifest.fixtureCommit, fixture.source.fixtureRevision);
  for (const [file, digest] of Object.entries(fixture.source.files)) {
    assert.equal(hash(await readFile(join(root, file))), digest, `Host fixture drift: ${file}`);
  }
  const pin = manifest.tools.find((tool: { tool: string }) => tool.tool === 'technitium-axi');
  assert.equal(hash(await readFile(pin.tarball)), pin.sha256);
  assert.equal(sha256, pin.sha256, 'Current tarball differs from the reviewed host package pin');
  const hostPackage = join(root, 'tools/node_modules/@knowttl/technitium-axi');
  assert.ok((await realpath(hostPackage)).startsWith(`${root}/tools/node_modules/`), 'Host package must be installed, not linked to a source checkout');
  const hostRequire = createRequire(await realpath(join(hostPackage, 'package.json')));
  const hostCodec = JSON.parse(await readFile(new URL('../package.json', pathToFileURL(hostRequire.resolve('@toon-format/toon'))), 'utf8'));
  assert.equal(hostCodec.version, '2.3.1', 'Host-installed tool must resolve the pinned TOON 2.3.1 dependency from its real package path');
  const hostExecutable = join(hostPackage, 'bin/technitium-axi.js');
  for (const file of ['package.json', 'bin/technitium-axi.js', 'dist/cli.js', 'dist/catalogue.js', 'dist/credentials.js', 'dist/credential-validator.js', 'dist/private-file.js', 'dist/vendor.js', 'dist/errors.js', 'dist/reads.js', 'dist/read-contracts.js', 'dist/archive-contract.js', 'axi-credential.schema.json', 'command-inventory.json']) {
    assert.deepEqual(await readFile(join(hostPackage, file)), await readFile(join(packageRoot, file)), `Installed package differs: ${file}`);
  }
  const scratch = join(temporary, 'host');
  await mkdir(scratch, { mode: 0o700 });
  const password = 'SYNTHETIC-bootstrap-password-1';
  const replacement = 'SYNTHETIC-replacement-password-2';
  const vendorToken = 'SYNTHETIC-host-"/+=alpha';
  if (protectedTask) vendors!.tokens.set('alpha', vendorToken);
  const bootstrap = join(scratch, 'bootstrap-password');
  await writeFile(bootstrap, password, { mode: 0o600 });
  const clockOffset = join(scratch, 'clock-offset');
  await writeFile(clockOffset, '0', { mode: 0o600 });
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = (reservation.address() as AddressInfo).port;
  await new Promise(resolve => reservation.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const serverEnv = { ...env, ARTIUM_FIXTURE_ROOT: root, ARTIUM_FIXTURE_PORT: String(port), ARTIUM_FIXTURE_SCRATCH: scratch,
    ARTIUM_AXI_MASTER_KEY: Buffer.alloc(32, 17).toString('base64'), ARTIUM_AXI_DATABASE_FILE: join(scratch, 'data', 'artium.db'),
    ARTIUM_AXI_ADMIN_USERNAME: 'fixture-admin', ARTIUM_AXI_ADMIN_PASSWORD_FILE: bootstrap,
    ARTIUM_FIXTURE_CLOCK_OFFSET_FILE: clockOffset,
    TECHNITIUM_AXI_ORIGIN: origins?.[1] ?? 'https://127.0.0.1:9444', TECHNITIUM_AXI_AUTH: 'token',
    TECHNITIUM_AXI_TOKEN_KIND: 'api', TECHNITIUM_AXI_TOKEN: 'SYNTHETIC-conflicting-developer-token' };
  const server = spawn(process.execPath, [fileURLToPath(new URL('./artium-server.ts', import.meta.url))], {
    cwd: root, env: serverEnv, signal, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise(resolve => server.once('close', resolve));
  const startups: { argv: string[]; executableSha256: string; pid: number }[] = [];
  const traces: { method: string; path: string; headers: Record<string, string | null>; inputHash: string; identity: string }[] = [];
  let output = '';
  let errors = '';
  const ready = new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`Artium startup timed out: ${errors}`)), 20000);
    server.once('error', reject);
    server.once('close', () => { clearTimeout(deadline); reject(new Error(`Artium exited before readiness: ${errors}`)); });
    server.stdout.on('data', bytes => {
      output += bytes;
      let newline;
      while ((newline = output.indexOf('\n')) >= 0) {
        const line = output.slice(0, newline);
        output = output.slice(newline + 1);
        if (line) startups.push(JSON.parse(line));
      }
    });
    server.stderr.on('data', bytes => {
      errors += bytes;
      if (errors.split('\n').some(line => { try { return JSON.parse(line).event === 'listening'; } catch { return false; } })) {
        clearTimeout(deadline);
        resolve();
      }
    });
  });
  async function request(path: string, body?: unknown, actor?: Record<string, string>, method = body === undefined ? 'GET' : 'POST', identity = 'fixture-admin') {
    const encoded = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string> = { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...actor };
    const response = await fetch(`${origin}${path}`, { method, headers, body: encoded!, signal });
    traces.push({ method, path, headers: { accept: headers.accept!, contentType: headers['content-type'] ?? null,
      authorization: headers.authorization ? 'present' : 'absent' }, inputHash: hash(encoded ?? ''), identity });
    const value = response.status === 204 ? null : await response.json();
    return { status: response.status, value };
  }
  const success = async (...args: Parameters<typeof request>) => {
    const response = await request(...args);
    assert.ok(response.status >= 200 && response.status < 300, `${args[0]}: ${JSON.stringify(response.value)}`);
    return response.value;
  };
  const cli = join(root, 'dist/cli/artium-axi.mjs');
  const clientEnv = (identity: string) => ({ ...env, XDG_CONFIG_HOME: join(scratch, identity), ARTIUM_AXI_URL: origin, ARTIUM_AXI_TEST_HTTP: '1' });
  async function login(identity: string, initial: string, next: string): Promise<Record<string, string>> {
    const client = clientEnv(identity);
    const first = await run(process.execPath, [cli, 'login', '--username', identity, '--password-stdin'], { env: client, stdin: initial });
    assert.notEqual(first.code, 0, 'Initial password must require replacement');
    assert.equal((decode(first.stdout) as unknown as DiscoveryOutput).error.code, 'PASSWORD_CHANGE_REQUIRED');
    const changed = await run(process.execPath, [cli, 'passwd', '--password-stdin'], { env: client, stdin: next });
    assert.equal(changed.code, 0, changed.stdout + changed.stderr);
    const second = await run(process.execPath, [cli, 'login', '--username', identity, '--password-stdin'], { env: client, stdin: next });
    assert.equal(second.code, 0, second.stdout + second.stderr);
    const session = JSON.parse(await readFile(join(scratch, identity, 'artium-axi/session.json'), 'utf8'));
    return { authorization: `Bearer ${session.accessToken}` };
  }
  try {
    await ready;
    assert.deepEqual(await success('/health/ready'), { status: 'ok' });
    const admin = await login('fixture-admin', password, replacement);
    const reauth = await success('/v1/auth/reauth', { password: replacement }, admin);
    admin['x-artium-reauth-ticket'] = reauth.ticket;
    const tool = await success('/v1/admin/tools/technitium-axi', undefined, admin);
    await success('/v1/admin/tools/technitium-axi/credential', {
      expectedRevision: 0, expectedToolRevision: tool.revision,
      value: { origin: origins?.[0] ?? 'https://127.0.0.1:9443', auth: 'token', tokenKind: 'api', token: protectedTask ? vendorToken : 'SYNTHETIC-staged-token-alpha',
        ...(protectedTask ? { caFile: await readFile(vendors!.caFile, 'utf8'), tlsServerName: 'localhost' } : {}) },
    }, admin, 'PUT');
    const current = await success('/v1/admin/tools/technitium-axi', undefined, admin);
    await success('/v1/admin/tools/technitium-axi', { enabled: true, expectedRevision: current.revision }, admin, 'PATCH');
    const role = await success('/v1/admin/roles', { name: 'Synthetic discovery readers' }, admin);
    await success(`/v1/admin/roles/${role.id}/tools`, { tools: ['technitium-axi'], expectedRevision: role.revision }, admin, 'PUT');
    const actors: Record<string, Record<string, string>> = {};
    for (const identity of fixture.seed.callers) {
      await success('/v1/admin/users', { username: identity, displayName: identity, temporaryPassword: `SYNTHETIC-initial-${identity}`,
        administrator: false, roleIds: fixture.seed.granted.includes(identity) ? [role.id] : [] }, admin);
      actors[identity] = await login(identity, `SYNTHETIC-initial-${identity}`, `SYNTHETIC-replacement-${identity}`);
    }
    const { version } = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
    for (const flag of ['--version', '-v', '-V']) {
      const shown = await run(process.execPath, [cli, 'technitium-axi', flag], { env: clientEnv('alpha') });
      assert.equal(shown.code, 0, shown.stdout + shown.stderr);
      assert.equal(shown.stdout, `${version}\n`);
    }
    const help = await run(process.execPath, [cli, 'technitium-axi', '--help'], { env: clientEnv('alpha') });
    assert.equal(help.code, 0, help.stdout + help.stderr);
    assert.deepEqual((decode(help.stdout) as unknown as DiscoveryOutput).commands.map((command: { command: string }) => command.command), JSON.parse(await readFile(join(packageRoot, 'command-inventory.json'), 'utf8')).commands.map((command: { command: string }) => command.command));
    for (const [command, file] of [['schema', 'axi-credential.schema.json'], ['inventory', 'command-inventory.json']]) {
      const result = await run(process.execPath, [cli, 'technitium-axi', command!, '--json'], { env: clientEnv('alpha') });
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), JSON.parse(await readFile(join(packageRoot, file!), 'utf8')));
    }
    const runPath = fixture.request.run.path;
    const result = await success(runPath, { args: ['--version'] }, actors.alpha, 'POST', 'alpha');
    assert.deepEqual(Object.keys(result).sort(), fixture.response.runFields.toSorted());
    assert.equal(result.stdout, `${version}\n`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.source, 'technitium-axi');
    const denied = await request(runPath, { args: ['--help'] }, actors.beta, 'POST', 'beta');
    assert.equal(denied.value.error.code, fixture.expected.ungrantedCaller);
    if (protectedTask) {
      const invoke = async (args: string[]) => {
        const result = await run(process.execPath, [cli, 'technitium-axi', ...args, '--json'], { env: clientEnv('alpha') });
        assert.equal(result.code, 0, result.stdout + result.stderr);
        for (const secret of [vendorToken, JSON.stringify(vendorToken).slice(1, -1), encodeURIComponent(vendorToken), 'SYNTHETIC-conflicting-developer-token']) {
          assert.ok(!`${result.stdout}${result.stderr}${errors}${JSON.stringify(startups)}`.includes(secret), 'Hosted ordinary output contains a credential');
        }
        return JSON.parse(result.stdout);
      };
      const before = vendors!.traces.length;
      await invoke(['--help']);
      assert.equal(vendors!.traces.length, before);
      const status = await invoke(['status']);
      assert.deepEqual(status, { status: 'ok', server: 'dns-alpha.example.test', hasDefaultCredentials: false, ssoEnabled: false });
      assert.equal(vendors!.traces.at(-1)!.bearerHash, null);
      const sources = await invoke(['auth', 'status']);
      assert.equal(sources.profile, 'artium');
      assert.deepEqual(sources.tokenSource, { env: 'ARTIUM_SECRET_0' });
      const session = await invoke(['user', 'session', 'get']);
      assert.equal(session.username, 'planner');
      assert.equal(session.tokenName, 'automation-1');
      assert.equal(session.info.version, '15.4');
      assert.equal(session.info.permissions.Administration.canModify, false);
      assert.equal(session.hasDnssecPrivateKeys, false);
      assert.equal(vendors!.traces.at(-1)!.bearerHash, hash(vendorToken));
      assert.equal(vendors!.traces.at(-1)!.identity, 'alpha');
      assert.equal(session.result.operation, 'OP-006');
      // Grant beta the tool too: result ownership must apply independently of tool policy.
      const users = await success('/v1/admin/users', undefined, admin);
      const beta = users.users.find((user: { username: string }) => user.username === 'beta');
      await success(`/v1/admin/users/${beta.id}/roles`, { roleIds: [role.id], expectedRevision: beta.revision }, admin, 'PUT');
      const rejected = await request(session.result.path, undefined, actors.beta, 'GET', 'beta');
      assert.equal(rejected.value.error.code, 'NOT_FOUND');
      const delivered = await fetch(`${origin}${session.result.path}`, { headers: actors.alpha!, signal });
      assert.equal(delivered.status, 200);
      const bytes = Buffer.from(await delivered.arrayBuffer());
      assert.equal(hash(bytes), session.result.sha256);
      assert.equal(JSON.parse(bytes.toString()).token, vendorToken);
      assert.equal((await request(session.result.path, undefined, actors.alpha)).value.error.code, 'NOT_FOUND');
      const audit = await success('/v1/admin/audit?tool=technitium-axi', undefined, admin);
      assert.ok(!JSON.stringify(audit).includes(vendorToken));
      assert.ok(audit.records.some((record: { event: string; arguments: string }) => record.event === 'protected-result' && JSON.parse(record.arguments).sha256 === session.result.sha256));
      for (const args of [['status', '--config', '/tmp/developer.json'], ['user', 'session', 'get', '--result-file', '/tmp/stolen.json']]) {
        const count = vendors!.traces.length;
        const rejected = await request(runPath, { args }, actors.alpha);
        assert.ok(rejected.status >= 400);
        assert.equal(vendors!.traces.length, count);
      }
      assert.ok(vendors!.traces.slice(before).every(trace => trace.identity === 'alpha'));
      const hostProfile = { origin: origins![0], auth: 'token', tokenKind: 'api', token: vendorToken,
        caFile: await readFile(vendors!.caFile, 'utf8'), tlsServerName: 'localhost' };
      const replace = async (value: unknown, accepted = true) => {
        const credential = await success('/v1/admin/tools/technitium-axi/credential', undefined, admin);
        const tool = await success('/v1/admin/tools/technitium-axi', undefined, admin);
        const count = vendors!.traces.length;
        const response = await request('/v1/admin/tools/technitium-axi/credential', {
          expectedRevision: credential.revision, expectedToolRevision: tool.revision, value,
        }, admin, 'PUT');
        if (accepted) assert.ok(response.status < 300, JSON.stringify(response.value));
        else {
          assert.equal(response.value.error.code, 'INVALID_INPUT');
          assert.equal(vendors!.traces.length, count);
        }
      };
      await replace({ ...hostProfile, token: { env: 'DEVELOPER_TOKEN' } }, false);
      await replace({ ...hostProfile, unexpected: true }, false);
      const pending = await invoke(['user', 'session', 'get']);
      await replace({ ...hostProfile, tlsServerName: 'wrong.example.test' });
      const count = vendors!.traces.length;
      const badTrust = await run(process.execPath, [cli, 'technitium-axi', 'user', 'session', 'get', '--json'], { env: clientEnv('alpha') });
      assert.notEqual(badTrust.code, 0);
      assert.equal(JSON.parse(badTrust.stdout).error.code, 'TRANSPORT_FAILED');
      assert.equal(vendors!.traces.length, count);
      assert.equal((await request(pending.result.path, undefined, actors.alpha)).value.error.code, 'NOT_FOUND');
      await replace(hostProfile);
      if (readTask) {
        await readJourney({ task, temporary, env, run, vendors: vendors!, selectedToken: vendorToken,
          configureHosted: tokenKind => replace({ ...hostProfile, tokenKind }),
          async invokeHosted(args, json) {
            const clientArgs = [...args];
            const resultIndex = clientArgs.indexOf('--result-file');
            const destination = resultIndex < 0 ? undefined : clientArgs[resultIndex + 1];
            if (resultIndex >= 0) clientArgs.splice(resultIndex, 2);
            const result = await run(process.execPath, [cli, 'technitium-axi', ...clientArgs, ...(json ? ['--json'] : [])], { env: clientEnv('alpha') });
            if (result.code === 0) assert.equal(result.stderr, '');
            else if (result.stderr) assert.match(result.stderr, /^artium-axi: request_id [a-f0-9-]{36}\n$/);
            const value = result.stdout.trimStart().startsWith('{') ? JSON.parse(result.stdout) : (decode(result.stdout) as unknown as DiscoveryOutput);
            for (const canary of [vendorToken, 'SYNTHETIC-opaque-canary', 'SYNTHETIC-tsig-canary', 'SYNTHETIC-proxy-canary']) assert.ok(!`${result.stdout}${result.stderr}`.includes(canary));
            if (result.code === 0 && value.result) {
              assert.match(value.result.operation, /^OP-\d{3}$/);
              assert.equal((await request(value.result.path, undefined, actors.beta, 'GET', 'beta')).value.error.code, 'NOT_FOUND');
              const wrongOperation = value.result.operation === 'OP-079' ? 'OP-075' : 'OP-079';
              const changedOperationPath = value.result.path.replace(`/${value.result.operation}/`, `/${wrongOperation}/`);
              assert.notEqual(changedOperationPath, value.result.path);
              assert.equal((await request(changedOperationPath, undefined, actors.alpha)).value.error.code, 'NOT_FOUND');
              const received = await fetch(`${origin}${value.result.path}`, { headers: actors.alpha!, signal });
              assert.equal(received.status, 200);
              const bytes = Buffer.from(await received.arrayBuffer());
              assert.equal(hash(bytes), value.result.sha256);
              if (destination) await writeFile(destination, bytes, { mode: 0o600 });
              assert.equal((await request(value.result.path, undefined, actors.alpha)).value.error.code, 'NOT_FOUND');
            }
            return { ...result, value };
          },
        });
        const audit = await success('/v1/admin/audit?tool=technitium-axi', undefined, admin);
        for (const canary of [vendorToken, 'SYNTHETIC-opaque-canary', 'SYNTHETIC-tsig-canary', 'SYNTHETIC-proxy-canary']) assert.ok(!JSON.stringify(audit).includes(canary));
        if (task === 'B2.02') {
          const pending = await invoke(['user', 'session', 'get']);
          await writeFile(clockOffset, '360000');
          assert.equal((await request(pending.result.path, undefined, actors.alpha)).value.error.code, 'NOT_FOUND');
          await writeFile(clockOffset, '0');
        }
      }
    }
    const cases = [
      [{ args: ['--bogus'] }, fixture.expected.unknownFlag],
      [{ args: ['--help'], stdin: '' }, fixture.expected.fileOnDiscovery],
      [{ args: ['--help'], files: [fixture.request.inputFile.example] }, fixture.expected.fileOnDiscovery],
      [{ args: ['--help'], files: [{ ...fixture.request.inputFile.example, name: '../input.json' }] }, fixture.expected.invalidFile],
      [{ args: ['--help'], files: [{ ...fixture.request.inputFile.example, size: 3 }] }, fixture.expected.invalidFile],
      [{ args: ['--help'], files: [{ ...fixture.request.inputFile.example, contentBase64: 'e31=' }] }, fixture.expected.invalidFile],
      [{ args: ['--help'], files: [fixture.request.inputFile.example, fixture.request.inputFile.example] }, fixture.expected.invalidFile],
    ];
    for (const [body, expected] of cases) {
      const rejected = await request(runPath, body, actors.alpha, 'POST', 'alpha');
      assert.equal(rejected.value.error.code, expected);
    }
    const preparePath = `${fixture.request.transfer.prefixes[0]}/prepare`;
    const acceptedShape = await request(preparePath, fixture.request.transfer.prepare, admin);
    assert.equal(acceptedShape.value.error.code, 'TOOL_DISABLED', 'Valid transfer input reaches the real disabled-tool policy');
    for (const invalid of [
      { ...fixture.request.transfer.prepare, targetDigest: 'not-a-sha256' },
      { ...fixture.request.transfer.prepare, unexpected: true },
      { ...fixture.request.transfer.prepare, selection: { operation: 'not-admitted', selector: 'alpha', type: 'bin' } },
    ]) {
      const rejected = await request(preparePath, invalid, admin);
      assert.equal(rejected.value.error.code, 'INVALID_INPUT');
    }
    const unsupported = await request('/v1/transfers/technitium/prepare', fixture.request.transfer.prepare, actors.alpha, 'POST', 'alpha');
    assert.equal(unsupported.value.error.code, fixture.expected.technitiumTransferRoute);
    assert.ok(startups.length >= 7, 'Host must start the actual packaged executable for public calls');
    for (const startup of startups) {
      assert.equal(startup.argv[0], process.execPath);
      assert.equal(startup.argv[1], hostExecutable);
      assert.equal(startup.executableSha256, hash(await readFile(join(packageRoot, 'bin/technitium-axi.js'))));
      assert.ok(Number.isInteger(startup.pid) && startup.pid > 0);
    }
    assert.ok(startups.some(startup => startup.argv.slice(2).join(' ') === 'schema --json'));
    assert.ok(startups.some(startup => startup.argv.slice(2).join(' ') === 'inventory --json'));
    assert.deepEqual(await readdir(join(scratch, 'calls')), []);
    const publicStartups = startups.map(startup => ({ ...startup,
      argv: ['node', '<host-installed-package>/bin/technitium-axi.js', ...startup.argv.slice(2)],
    }));
    console.log(JSON.stringify({ host: { fixtureRevision: manifest.fixtureCommit, manifestSha256: hash(manifestBytes),
      packageSha256: sha256, argvPaths: 'normalized after exact installed-path checks', processStarts: publicStartups, requests: traces } }));
    return ['artium:public-discovery', 'artium:authenticated-run-and-denial', 'artium:file-and-transfer-contract', 'artium:installed-process-provenance',
      ...(protectedTask ? [`artium:${task}:credential-and-result-custody`] : []),
      ...(readTask ? [`artium:${task}:read-contract-journey`] : [])];
  } finally {
    server.kill('SIGTERM');
    const deadline = setTimeout(() => server.kill('SIGKILL'), 5000);
    await closed;
    clearTimeout(deadline);
  }
}
