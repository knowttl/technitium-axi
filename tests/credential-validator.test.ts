import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Ajv } from 'ajv';
import { config as validateConfig, profile as validateProfile } from '../src/credential-validator.js';

const profileName = '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$';
const schema = JSON.parse(await readFile(new URL('../axi-credential.schema.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const ajv = new Ajv({ strict: true });
ajv.addKeyword({ keyword: 'x-secret', schemaType: 'boolean' });
const ajvProfile = ajv.compile(schema);
const ajvConfig = ajv.compile({
  type: 'object',
  additionalProperties: false,
  required: ['version', 'profiles'],
  properties: {
    version: { const: 1 },
    defaultProfile: { type: 'string', pattern: profileName },
    profiles: { type: 'object', propertyNames: { pattern: profileName }, additionalProperties: schema },
  },
});

const baseProfile = {
  origin: 'https://dns.example.test:53443',
  auth: 'token',
  tokenKind: 'api',
};

const profileCases: [string, unknown, boolean][] = [
  ['minimal valid profile', baseProfile, true],
  ['valid ipv4 origin with port', { ...baseProfile, origin: 'https://127.0.0.1:9443' }, true],
  ['valid ipv6 origin with port', { ...baseProfile, origin: 'https://[::1]:443' }, true],
  ['valid session tokenKind', { ...baseProfile, tokenKind: 'session' }, true],
  ['valid single-use tokenKind', { ...baseProfile, tokenKind: 'single-use' }, true],
  ['valid env secretRef', { ...baseProfile, token: { env: 'TECHNITIUM_AXI_TOKEN' } }, true],
  ['valid underscore env secretRef', { ...baseProfile, token: { env: '_TOKEN_0' } }, true],
  ['valid unix file secretRef', { ...baseProfile, token: { file: '/etc/technitium/token' } }, true],
  ['valid windows backslash file secretRef', { ...baseProfile, token: { file: 'C:\\secrets\\token' } }, true],
  ['valid windows slash file secretRef', { ...baseProfile, token: { file: 'C:/secrets/token' } }, true],
  ['valid stored secretRef', { ...baseProfile, token: { stored: true } }, true],
  ['valid optional fields with unicode surrogate pair', {
    ...baseProfile,
    username: '\u{1F600}',
    caFile: '/etc/ssl/ca.pem',
    tlsServerName: 'dns-1.example.test',
    writes: { allowWrites: true, operations: ['OP-002', 'OP-077.import', 'OP-143'] },
  }, true],
  ['valid empty writes operations', { ...baseProfile, writes: { allowWrites: false, operations: [] } }, true],
  ['rejects null', null, false],
  ['rejects array', [], false],
  ['rejects missing origin', { auth: 'token', tokenKind: 'api' }, false],
  ['rejects missing auth', { origin: 'https://dns.example.test', tokenKind: 'api' }, false],
  ['rejects missing tokenKind', { origin: 'https://dns.example.test', auth: 'token' }, false],
  ['rejects additional profile property', { ...baseProfile, extra: true }, false],
  ['rejects http origin', { ...baseProfile, origin: 'http://dns.example.test' }, false],
  ['rejects origin with path', { ...baseProfile, origin: 'https://dns.example.test/api' }, false],
  ['rejects origin with 6-digit port', { ...baseProfile, origin: 'https://dns.example.test:123456' }, false],
  ['rejects empty origin', { ...baseProfile, origin: '' }, false],
  ['rejects wrong auth const', { ...baseProfile, auth: 'password' }, false],
  ['rejects unknown tokenKind', { ...baseProfile, tokenKind: 'bearer' }, false],
  ['rejects inline token string', { ...baseProfile, token: 'inline-secret' }, false],
  ['rejects empty secretRef object', { ...baseProfile, token: {} }, false],
  ['rejects env secretRef starting with digit', { ...baseProfile, token: { env: '1TOKEN' } }, false],
  ['rejects env secretRef with hyphen', { ...baseProfile, token: { env: 'BAD-NAME' } }, false],
  ['rejects env secretRef with extra key', { ...baseProfile, token: { env: 'OK', extra: 1 } }, false],
  ['rejects relative file secretRef', { ...baseProfile, token: { file: 'relative/token' } }, false],
  ['rejects bare root slash file secretRef', { ...baseProfile, token: { file: '/' } }, false],
  ['rejects stored false secretRef', { ...baseProfile, token: { stored: false } }, false],
  ['rejects secretRef matching multiple oneOf branches', { ...baseProfile, token: { env: 'OK', stored: true } }, false],
  ['rejects empty username string', { ...baseProfile, username: '' }, false],
  ['rejects non-string username', { ...baseProfile, username: 42 }, false],
  ['rejects empty caFile string', { ...baseProfile, caFile: '' }, false],
  ['rejects empty tlsServerName', { ...baseProfile, tlsServerName: '' }, false],
  ['rejects tlsServerName with underscore', { ...baseProfile, tlsServerName: 'dns_1.example.test' }, false],
  ['rejects tlsServerName with slash', { ...baseProfile, tlsServerName: 'dns.example.test/path' }, false],
  ['accepts writes without allowWrites as an operation restriction', { ...baseProfile, writes: { operations: [] } }, true],
  ['accepts writes without operations', { ...baseProfile, writes: { allowWrites: false } }, true],
  ['accepts an empty writes object', { ...baseProfile, writes: {} }, true],
  ['accepts showSecrets', { ...baseProfile, showSecrets: true }, true],
  ['rejects non-boolean showSecrets', { ...baseProfile, showSecrets: 'true' }, false],
  ['rejects writes with extra property', { ...baseProfile, writes: { allowWrites: false, operations: [], extra: 1 } }, false],
  ['rejects writes with duplicate operation', { ...baseProfile, writes: { allowWrites: true, operations: ['OP-002', 'OP-002'] } }, false],
  ['rejects writes with unknown operation', { ...baseProfile, writes: { allowWrites: true, operations: ['OP-999'] } }, false],
  ['rejects writes with wildcard operation', { ...baseProfile, writes: { allowWrites: true, operations: ['*'] } }, false],
  ['rejects writes with non-boolean allowWrites', { ...baseProfile, writes: { allowWrites: 'true', operations: [] } }, false],
];

const configCases: [string, unknown, boolean][] = [
  ['valid empty profiles config', { version: 1, profiles: {} }, true],
  ['valid config with 1-char profile name', { version: 1, defaultProfile: 'a', profiles: { a: baseProfile } }, true],
  ['valid config with 64-char profile name', { version: 1, defaultProfile: 'a'.repeat(64), profiles: { ['a'.repeat(64)]: baseProfile } }, true],
  ['valid config with hyphen and underscore in name', { version: 1, defaultProfile: 'prod_1-a', profiles: { 'prod_1-a': baseProfile } }, true],
  ['rejects missing version', { profiles: {} }, false],
  ['rejects wrong version', { version: 2, profiles: {} }, false],
  ['rejects string version', { version: '1', profiles: {} }, false],
  ['rejects missing profiles', { version: 1 }, false],
  ['rejects array profiles', { version: 1, profiles: [] }, false],
  ['rejects extra config property', { version: 1, profiles: {}, extra: true }, false],
  ['rejects empty defaultProfile', { version: 1, defaultProfile: '', profiles: {} }, false],
  ['rejects 65-char defaultProfile', { version: 1, defaultProfile: 'a'.repeat(65), profiles: {} }, false],
  ['rejects defaultProfile starting with hyphen', { version: 1, defaultProfile: '-prod', profiles: {} }, false],
  ['rejects defaultProfile starting with underscore', { version: 1, defaultProfile: '_prod', profiles: {} }, false],
  ['rejects profile key exceeding 64 chars', { version: 1, profiles: { ['a'.repeat(65)]: baseProfile } }, false],
  ['rejects profile key with dot', { version: 1, profiles: { 'prod.1': baseProfile } }, false],
  ['rejects profile key starting with hyphen', { version: 1, profiles: { '-prod': baseProfile } }, false],
  ['rejects config containing invalid profile', { version: 1, profiles: { prod: { ...baseProfile, origin: 'http://insecure.example' } } }, false],
];

test('generated profile validator matches Ajv across valid and invalid fixtures', () => {
  for (const [label, fixture, expected] of profileCases) {
    assert.equal(ajvProfile(fixture), expected, `Ajv baseline mismatch for profile case: ${label}`);
    assert.equal(validateProfile(fixture), expected, `Generated validator mismatch for profile case: ${label}`);
  }
});

test('generated config validator matches Ajv across valid and invalid fixtures', () => {
  for (const [label, fixture, expected] of configCases) {
    assert.equal(ajvConfig(fixture), expected, `Ajv baseline mismatch for config case: ${label}`);
    assert.equal(validateConfig(fixture), expected, `Generated validator mismatch for config case: ${label}`);
  }
});

test('generated credential validator has no runtime Ajv or require imports', async () => {
  const source = await readFile(new URL('../src/credential-validator.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\brequire\s*\(|from\s+['"]ajv|node:module/);
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  assert.equal(manifest.dependencies?.ajv, undefined);
});
