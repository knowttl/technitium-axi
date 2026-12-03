import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { PrivateFiles } from './private-file.js';
import { invalid, ToolError } from './errors.js';

type SecretRef = { env: string } | { file: string } | { stored: true };
export interface Profile {
  origin: string;
  auth: 'token';
  tokenKind: 'api' | 'session' | 'single-use';
  token?: SecretRef;
  username?: string;
  caFile?: string;
  tlsServerName?: string;
  writes?: { allowWrites: boolean; operations: string[] };
}
interface Config { version: 1; defaultProfile?: string; profiles: Record<string, Profile> }
const profileName = '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$';
const files = new PrivateFiles();
const fields = { origin: 'ORIGIN', auth: 'AUTH', tokenKind: 'TOKEN_KIND', token: 'TOKEN', username: 'USERNAME', caFile: 'CA_FILE', tlsServerName: 'TLS_SERVER_NAME' };

export function configPath(explicit?: string): string {
  const base = process.platform === 'win32' ? process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming')
    : process.env.XDG_CONFIG_HOME && isAbsolute(process.env.XDG_CONFIG_HOME) ? process.env.XDG_CONFIG_HOME : join(homedir(), '.config');
  return resolve(explicit ?? process.env.TECHNITIUM_AXI_CONFIG ?? join(base, 'technitium-axi', 'config.json'));
}

function statePath(): string {
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
    : process.env.XDG_STATE_HOME && isAbsolute(process.env.XDG_STATE_HOME) ? process.env.XDG_STATE_HOME : join(homedir(), '.local', 'state');
  return join(base, 'technitium-axi', 'credentials.json');
}

function binding(profile: Profile) {
  return { origin: profile.origin, username: profile.username ?? null, tokenKind: profile.tokenKind,
    tlsServerName: profile.tlsServerName ?? null, caFile: profile.caFile ?? null };
}

async function storedCredentials(): Promise<Record<string, { binding: unknown; token: string }>> {
  try { return JSON.parse(await files.read(statePath())); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return {};
  }
}

export async function storeSession(name: string, profile: Profile, token: string): Promise<void> {
  const stored = await storedCredentials();
  stored[name] = { binding: binding(profile), token };
  await files.write(statePath(), JSON.stringify(stored));
}

export async function removeSession(name: string, profile: Profile, token: string): Promise<boolean> {
  const stored = await storedCredentials();
  if (!stored[name] || stored[name].token !== token || JSON.stringify(stored[name].binding) !== JSON.stringify(binding(profile))) return false;
  delete stored[name];
  await files.write(statePath(), JSON.stringify(stored));
  return true;
}

export async function acquisitionKey(): Promise<string> {
  const path = join(dirname(statePath()), 'acquisition-key');
  try { await files.create(path, randomBytes(32).toString('hex')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  return files.read(path);
}

export function readOnly(): boolean {
  const value = process.env.TECHNITIUM_AXI_READ_ONLY?.toLowerCase();
  if (value === undefined || ['0', 'false'].includes(value)) return false;
  if (['1', 'true'].includes(value)) return true;
  return invalid('TECHNITIUM_AXI_READ_ONLY must be a boolean');
}

interface CredentialSchema {
  properties: {
    origin: { pattern: string };
    auth: { const: string };
    tokenKind: { enum: string[] };
    tlsServerName: { pattern: string };
    writes: { properties: { operations: { items: { enum: string[] } } } };
  };
  definitions: {
    secretRef: {
      oneOf: [
        { properties: { env: { pattern: string } } },
        { properties: { file: { pattern: string } } },
        { properties: { stored: { const: true } } },
      ];
    };
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

let cachedValidator: Promise<{ profile: (value: unknown) => value is Profile; config: (value: unknown) => value is Config }> | undefined;

function validator() {
  return (cachedValidator ??= (async () => {
    const schema = JSON.parse(await readFile(new URL('../axi-credential.schema.json', import.meta.url), 'utf8')) as CredentialSchema;
    const originRe = new RegExp(schema.properties.origin.pattern);
    const authConst = schema.properties.auth.const;
    const tokenKinds = new Set(schema.properties.tokenKind.enum);
    const tlsServerNameRe = new RegExp(schema.properties.tlsServerName.pattern);
    const allowedOperations = new Set(schema.properties.writes.properties.operations.items.enum);
    const profileKeys = new Set(Object.keys(schema.properties));
    const configKeys = new Set(['version', 'defaultProfile', 'profiles']);
    const envRe = new RegExp(schema.definitions.secretRef.oneOf[0].properties.env.pattern);
    const fileRe = new RegExp(schema.definitions.secretRef.oneOf[1].properties.file.pattern);
    const profileNameRe = new RegExp(profileName);

    const secretRef = (value: unknown): boolean => {
      if (!isRecord(value)) return false;
      const keys = Object.keys(value);
      if (keys.length !== 1) return false;
      const key = keys[0];
      if (key === 'env') return typeof value.env === 'string' && envRe.test(value.env);
      if (key === 'file') return typeof value.file === 'string' && fileRe.test(value.file);
      if (key === 'stored') return value.stored === true;
      return false;
    };

    const profile = (value: unknown): value is Profile => {
      if (!isRecord(value)) return false;
      for (const key of Object.keys(value)) if (!profileKeys.has(key)) return false;
      if (typeof value.origin !== 'string' || !originRe.test(value.origin)) return false;
      if (value.auth !== authConst) return false;
      if (typeof value.tokenKind !== 'string' || !tokenKinds.has(value.tokenKind)) return false;
      if (Object.hasOwn(value, 'token') && !secretRef(value.token)) return false;
      if (Object.hasOwn(value, 'username') && (typeof value.username !== 'string' || value.username.length < 1)) return false;
      if (Object.hasOwn(value, 'caFile') && (typeof value.caFile !== 'string' || value.caFile.length < 1)) return false;
      if (Object.hasOwn(value, 'tlsServerName') && (typeof value.tlsServerName !== 'string' || !tlsServerNameRe.test(value.tlsServerName))) return false;
      if (Object.hasOwn(value, 'writes')) {
        if (!isRecord(value.writes)) return false;
        const keys = Object.keys(value.writes);
        if (keys.length !== 2 || !Object.hasOwn(value.writes, 'allowWrites') || !Object.hasOwn(value.writes, 'operations')) return false;
        if (typeof value.writes.allowWrites !== 'boolean' || !Array.isArray(value.writes.operations)) return false;
        const seen = new Set<string>();
        for (const operation of value.writes.operations) {
          if (typeof operation !== 'string' || !allowedOperations.has(operation) || seen.has(operation)) return false;
          seen.add(operation);
        }
      }
      return true;
    };

    const config = (value: unknown): value is Config => {
      if (!isRecord(value)) return false;
      for (const key of Object.keys(value)) if (!configKeys.has(key)) return false;
      if (value.version !== 1) return false;
      if (Object.hasOwn(value, 'defaultProfile') && (typeof value.defaultProfile !== 'string' || !profileNameRe.test(value.defaultProfile))) return false;
      if (!isRecord(value.profiles)) return false;
      for (const [name, entry] of Object.entries(value.profiles)) {
        if (!profileNameRe.test(name) || !profile(entry)) return false;
      }
      return true;
    };

    return { profile, config };
  })());
}

export async function loadConfig(path: string, explicit = false): Promise<Config> {
  let raw;
  try { raw = await files.read(path, false); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (explicit) invalid('Selected config file does not exist');
    return { version: 1, profiles: {} };
  }
  let config: unknown;
  try { config = JSON.parse(raw); } catch { invalid('Config must contain valid JSON'); }
  if (!(await validator()).config(config)) invalid('Invalid config, profile fields or SecretRef');
  for (const profile of Object.values(config.profiles)) {
    validateOrigin(profile);
    if (profile.caFile) profile.caFile = resolve(dirname(path), profile.caFile);
  }
  if (config.defaultProfile && !Object.hasOwn(config.profiles, config.defaultProfile)) invalid('Default profile does not exist');
  return config;
}

export async function selectProfile(options: { config?: string; profile?: string }) {
  readOnly();
  const path = configPath(options.config);
  const config = await loadConfig(path, options.config !== undefined || process.env.TECHNITIUM_AXI_CONFIG !== undefined);
  const requested = options.profile ?? process.env.TECHNITIUM_AXI_PROFILE;
  const envFields = Object.entries(fields).filter(([, field]) => process.env[`TECHNITIUM_AXI_${field}`] !== undefined);
  let name: string;
  let source: string;
  let profile: Profile;
  if (requested !== undefined) {
    if (!new RegExp(profileName).test(requested)) invalid('Invalid profile name');
    const selected = config.profiles[requested];
    if (!selected) throw new ToolError('PROFILE_NOT_FOUND', 'Selected profile does not exist', 'Run technitium-axi profile list');
    name = requested;
    source = options.profile !== undefined ? 'flag' : 'profile-env';
    profile = selected;
  } else if (envFields.length) {
    const value = Object.fromEntries(envFields.map(([field, suffix]) => [field, field === 'token'
      ? { env: 'TECHNITIUM_AXI_TOKEN' } : process.env[`TECHNITIUM_AXI_${suffix}`]]));
    if (!(await validator()).profile(value)) invalid('Incomplete or invalid environment profile');
    if (value.caFile && !isAbsolute(value.caFile)) invalid('Environment caFile must be an absolute path');
    name = 'env'; source = 'environment'; profile = value;
  } else {
    const names = Object.keys(config.profiles);
    const selected = config.defaultProfile ?? (names.length === 1 ? names[0] : undefined);
    if (!selected) throw new ToolError(names.length ? 'PROFILE_AMBIGUOUS' : 'PROFILE_REQUIRED', 'Select a credential profile', 'Use --config <file> --profile <name>');
    name = selected; source = config.defaultProfile ? 'default' : 'sole'; profile = config.profiles[name]!;
  }
  validateOrigin(profile);
  const tokenRef = profile.token ?? { env: 'TECHNITIUM_AXI_TOKEN' };
  const tokenSource = 'env' in tokenRef ? { env: tokenRef.env } : 'file' in tokenRef ? { file: tokenRef.file } : { stored: statePath() };
  return { name, source, path, profile, tokenSource, async token(): Promise<string> {
    let token: string | undefined;
    if ('env' in tokenRef) token = process.env[tokenRef.env];
    else if ('file' in tokenRef) token = (await files.read(tokenRef.file)).replace(/^\uFEFF/, '').trimEnd();
    else {
      const stored = await storedCredentials();
      const entry = stored[name];
      if (entry && JSON.stringify(entry.binding) === JSON.stringify(binding(profile))) token = entry.token;
    }
    if (!token) throw new ToolError('AUTH_REQUIRED', 'A supplied token is required', 'Set the environment variable or protected file named by the selected token SecretRef', 1);
    if (/[\s\x00-\x1f\x7f]/.test(token)) invalid('Token contains invalid header characters');
    return token;
  } };
}

function validateOrigin(profile: Profile): void {
  let url;
  try { url = new URL(profile.origin); } catch { invalid('Invalid HTTPS origin'); }
  if (url.origin !== profile.origin || url.protocol !== 'https:') invalid('Use a canonical HTTPS origin without a path, query or userinfo');
}
