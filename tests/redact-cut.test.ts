import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readOperation } from '../dist/reads.js';
import { settingSecrets } from '../dist/configuration.js';
import { checkStatus, cut, Redactor } from '../dist/vendor.js';

// Credentials are hidden before any length cut. Synthetic values against a loopback fake only.
const token = 'SYNTHETIC-token?with/odd+bytes~>canary';

async function served(contentType: string, body: string) {
  const temporary = await mkdtemp(join(tmpdir(), 'technitium-cut-'));
  const tls = { key: await readFile(new URL('fixtures/localhost-key.pem', import.meta.url)), cert: await readFile(new URL('fixtures/localhost-cert.pem', import.meta.url)) };
  const caFile = join(temporary, 'ca.pem');
  await writeFile(caFile, tls.cert, { mode: 0o600 });
  const server = createServer(tls, (incoming, outgoing) => {
    incoming.resume();
    incoming.on('end', () => { outgoing.writeHead(200, { 'content-type': contentType }); outgoing.end(body); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = { origin: `https://127.0.0.1:${(server.address() as AddressInfo).port}`, auth: 'token' as const, tokenKind: 'api' as const, caFile, tlsServerName: 'localhost' };
  return { profile, async [Symbol.asyncDispose]() { server.close(); await rm(temporary, { recursive: true, force: true }); } };
}

for (const [name, limit, place] of [['vendor message', 300, 'message'], ['Prometheus text', 1000, 'text'], ['bounded string', 1000, 'string']] as const) {
  for (const shift of [0, 1, 5, 9]) test(`a ${name} hides a credential that crosses its cut at ${shift}`, async () => {
    const redactor = new Redactor();
    redactor.add(token);
    const text = `${'a'.repeat(limit - token.length + 5 + shift)}${token}${'b'.repeat(20)}`;
    let shown: string;
    if (place === 'message') {
      shown = (() => { try { checkStatus({ status: 'error', errorMessage: text }, redactor); return ''; } catch (error) { return (error as Error).message; } })();
    } else {
      await using fake = await served(place === 'text' ? 'text/plain' : 'application/json',
        place === 'text' ? text : JSON.stringify({ status: 'ok', response: { displayName: text } }));
      const result = await readOperation(fake.profile, place === 'text' ? 'dashboard metrics text' : 'user profile get', token, {}, false, redactor);
      const projection = result.projection as unknown as { text?: string; response?: { displayName?: string } };
      shown = place === 'text' ? projection.text! : projection.response!.displayName!;
      assert.ok(shown.length > limit - 30, 'the cut keeps the text before the credential');
    }
    assert.doesNotMatch(shown, /SYNT|ken\?|canary/);
    assert.doesNotMatch(shown, /\[REDAC?T?E?D?$|\[$/);
  });
}

test('a cut keeps ordinary text and counts exactly as before', async () => {
  const redactor = new Redactor();
  redactor.add(token);
  const text = 'x'.repeat(1500);
  assert.deepEqual(cut(text, 1000, redactor), { text: text.slice(0, 1000), cut: true });
  assert.deepEqual(cut(text, 1500, redactor), { text, cut: false });
  await using fake = await served('application/json', JSON.stringify({ status: 'ok', response: { displayName: text } }));
  const result = await readOperation(fake.profile, 'user profile get', token, {}, false, redactor);
  const projection = result.projection as unknown as { response: { displayName: string }; output: { truncations: unknown } };
  assert.equal(projection.response.displayName, text.slice(0, 1000));
  assert.deepEqual(projection.output.truncations, { 'response.displayName': { returned: 1000, available: 1500 } });
});

test('a cut never lands inside a mark', () => {
  const redactor = new Redactor();
  redactor.add(token);
  for (let limit = 1; limit < 12; limit++) assert.equal(cut(`a${token}`, limit, redactor).text, limit < 11 ? 'a' : 'a[REDACTED]');
});

test('the own credential is hidden as base64, base64url and percent-encoded base64 at every offset', () => {
  const redactor = new Redactor();
  redactor.add(token);
  let count = 0;
  const mixed = (text: string) => text.replace(/%[0-9A-F]{2}/g, escape => count++ % 2 ? escape.toLowerCase() : escape);
  const all = [0, 1, 2].map(pad => Buffer.from(`${'x'.repeat(pad)}${token}`).toString('base64')).join('');
  assert.match(all, /\+/);
  assert.match(all, /\//);
  for (const pad of [0, 1, 2]) {
    const base64 = Buffer.from(`${'x'.repeat(pad)}${token}`).toString('base64');
    for (const form of [base64, base64.replaceAll('+', '-').replaceAll('/', '_'), mixed(encodeURIComponent(base64)), base64.replaceAll('/', '\\/')]) {
      const shown = redactor.text(`seen ${form} end`);
      assert.match(shown, /\[REDACTED\]/, form);
      assert.ok(shown.split('[REDACTED]').every(part => part.length < 14), `${form} -> ${shown}`);
    }
  }
});

test('a credential of 8 characters is hidden in a base64 core, a shorter one only in full base64', () => {
  const redactor = new Redactor();
  redactor.add('eight888');
  redactor.add('seven77');
  assert.match(redactor.text(Buffer.from('xeight888').toString('base64')), /\[REDACTED\]/);
  assert.equal(redactor.text(Buffer.from('seven77').toString('base64')), '[REDACTED]');
  assert.equal(redactor.text(Buffer.from('xseven77').toString('base64')), Buffer.from('xseven77').toString('base64'));
});

test('a credential with a lone surrogate is registered without URL forms', () => {
  const redactor = new Redactor();
  const lone = 'SYNTHETIC\uD800lone-canary';
  assert.doesNotThrow(() => redactor.add(lone));
  assert.equal(redactor.text(`a ${lone} b ${JSON.stringify(lone)}`), `a [REDACTED] b "[REDACTED]"`);
});

test('a percent-encoded form is found at index 0 and right after the former match', () => {
  const redactor = new Redactor();
  redactor.add('2/');
  assert.equal(redactor.text('2%2f2%2F'), '[REDACTED][REDACTED]');
});

test('two redactors at the same time each hide their own credential before the cut', () => {
  const first = new Redactor(), second = new Redactor();
  first.add('SYNTHETIC-first-canary');
  second.add('SYNTHETIC-second-canary');
  const message = (secret: string, redactor: InstanceType<typeof Redactor>) => {
    try { checkStatus({ status: 'error', errorMessage: `${'a'.repeat(290)}${secret}` }, redactor); return ''; } catch (error) { return (error as Error).message; }
  };
  assert.doesNotMatch(message('SYNTHETIC-first-canary', first), /SYNT/);
  assert.doesNotMatch(message('SYNTHETIC-second-canary', second), /SYNT/);
  assert.equal(cut(`a${'SYNTHETIC-first-canary'}`, 5, first).text, 'a');
  assert.equal(cut(`a${'SYNTHETIC-second-canary'}`, 5, second).text, 'a');
});

test('a vendor message hides a credential with a line break', () => {
  const redactor = new Redactor();
  const secret = 'SYNTHETIC-line\nbreak-canary';
  redactor.add(secret);
  assert.throws(() => checkStatus({ status: 'error', errorMessage: `bad ${secret} end` }, redactor), { message: 'Server reported an operation failure: bad [REDACTED] end' });
});

test('text that hiding made longer than its limit is reported as cut', async () => {
  const redactor = new Redactor();
  const short = 'SYNTH-08';
  redactor.add(short);
  const text = `${'a'.repeat(992)}${short}`;
  {
    await using fake = await served('text/plain', text);
    const result = await readOperation(fake.profile, 'dashboard metrics text', token, {}, false, redactor);
    assert.equal((result.projection as { complete?: boolean }).complete, false);
  }
  await using fake = await served('application/json', JSON.stringify({ status: 'ok', response: { displayName: text } }));
  const result = await readOperation(fake.profile, 'user profile get', token, {}, false, redactor);
  const projection = result.projection as unknown as { output: { complete: boolean; truncations?: unknown } };
  assert.equal(projection.output.complete, false);
  assert.deepEqual(projection.output.truncations, { 'response.displayName': { returned: 992, available: 1000 } });
});

test("hides the RFC 3986 percent form of a secret with ! ' ( ) or *", () => {
  const redactor = new Redactor();
  const secret = "SYNTHETIC-it's(a)*canary!/two";
  redactor.add(secret);
  const strict = (text: string) => text.replace(/[!'()*]/g, letter => `%${letter.charCodeAt(0).toString(16).toUpperCase()}`);
  for (const form of [strict(encodeURIComponent(secret)), strict(encodeURIComponent(secret)).replace(/%[0-9A-F]{2}/g, escape => escape.toLowerCase()), strict(encodeURI(secret))]) {
    assert.match(form, /%2[1789A]/i);
    assert.equal(redactor.text(`a ${form} b`), 'a [REDACTED] b', form);
  }
});

test('hides a secret whose / is escaped, also inside JSON', () => {
  for (const secret of ['SYNTHETIC-token?with/odd+bytes~>canary', 'SYNTHETIC"a/b\nc', 'a/b"c']) {
    const redactor = new Redactor();
    redactor.add(secret);
    assert.equal(redactor.text(`x ${secret.replaceAll('/', '\\/')} y`), 'x [REDACTED] y');
    assert.equal(redactor.text(JSON.stringify(secret).replaceAll('/', '\\/')), '"[REDACTED]"');
  }
});

test('settings secrets come from the field list and skip masks', () => {
  assert.deepEqual(settingSecrets({ defaultRecordTtl: 300, proxy: { type: 'Http', password: 'proxy-secret' }, webServiceTlsCertificatePassword: '************', dnsTlsCertificatePassword: 'tls-secret',
    tsigKeys: [{ keyName: 'one', sharedSecret: 'tsig-secret', algorithmName: 'hmac-sha256' }, { keyName: 'two', sharedSecret: '', algorithmName: 'hmac-sha256' }] }),
  ['tsig-secret', 'tls-secret', 'proxy-secret']);
});
