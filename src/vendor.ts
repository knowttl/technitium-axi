import { request } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import type { Profile } from './credentials.js';
import { ToolError } from './errors.js';
import { PrivateFiles } from './private-file.js';

// A form to find in text. Its percent escapes match with their hex digits in
// any case, every other character exactly. The search looks for the longest
// part without such digits, so the text itself is never rewritten to match.
type Form = { text: string; anyCase: Set<number>; anchor: string; offset: number };

const compiled = new Map<string, Form>();
function compileForm(text: string): Form {
  const known = compiled.get(text);
  if (known) return known;
  const anyCase = new Set<number>();
  for (const { index } of text.matchAll(/%[0-9a-f]{2}/gi)) {
    for (const at of [index + 1, index + 2]) if (/[a-f]/i.test(text[at]!)) anyCase.add(at);
  }
  let offset = 0, length = 0;
  for (let start = 0, at = 0; at <= text.length; at++) {
    if (at < text.length && !anyCase.has(at)) continue;
    if (at - start > length) { offset = start; length = at - start; }
    start = at + 1;
  }
  const form = { text, anyCase, anchor: text.slice(offset, offset + length), offset };
  compiled.set(text, form);
  return form;
}

// Whether the form stands at this place in the text.
function formAt(text: string, at: number, form: Form): boolean {
  if (at < 0 || at + form.text.length > text.length) return false;
  for (let index = 0; index < form.text.length; index++) {
    const found = text[at + index]!, wanted = form.text[index]!;
    if (found !== wanted && !(form.anyCase.has(index) && found.toLowerCase() === wanted.toLowerCase())) return false;
  }
  return true;
}

function indexOfForm(text: string, form: Form, from: number): number {
  for (let at = text.indexOf(form.anchor, from + form.offset); at !== -1; at = text.indexOf(form.anchor, at + 1)) {
    if (formAt(text, at - form.offset, form)) return at - form.offset;
  }
  return -1;
}

// Replaces one form, left to right. A random credential fails the comparison
// within a few characters, so only a form that repeats itself costs more time.
function replaceForm(text: string, form: string, replacement: string): string {
  if (!form.includes('%')) return text.split(form).join(replacement);
  const wanted = compileForm(form);
  let result = '', from = 0;
  for (let at = indexOfForm(text, wanted, 0); at !== -1; at = indexOfForm(text, wanted, from)) {
    result += text.slice(from, at) + replacement;
    from = at + form.length;
  }
  return result + text.slice(from);
}

// Values shorter than this are hidden in raw, escaped, encoded and full base64 form only,
// because their base64 cores would be too short to be unambiguous.
const MIN_ENCODED_SECRET = 8;
const MARK = '[REDACTED]';

export class Redactor {
  private readonly values = new Set<string>();
  add(value: string): void {
    if (!value) return;
    const escaped = JSON.stringify(value).slice(1, -1);
    // JSON writers may escape / as \/.
    const forms = [value, escaped, value.replaceAll('/', '\\/'), escaped.replaceAll('/', '\\/'), Buffer.from(value).toString('base64')];
    // RFC 3986 also escapes ! ' ( ) and *, which encodeURIComponent and encodeURI leave alone.
    if (value.isWellFormed()) for (const encoded of [encodeURIComponent(value), encodeURI(value)]) forms.push(encoded, encoded.replace(/[!'()*]/g, letter => `%${letter.charCodeAt(0).toString(16).toUpperCase()}`));
    if (value.length >= MIN_ENCODED_SECRET) {
      const bytes = Buffer.from(value);
      // Each of the three byte alignments gives a stable core inside longer base64 text.
      for (const offset of [0, 1, 2]) {
        const core = Buffer.concat([Buffer.alloc(offset), bytes]).toString('base64').slice(Math.ceil(offset * 8 / 6), Math.floor((offset + bytes.length) * 8 / 6));
        forms.push(core, core.replaceAll('+', '-').replaceAll('/', '_'), encodeURIComponent(core), core.replaceAll('/', '\\/'));
      }
    }
    for (const form of forms) this.values.add(form);
  }
  text(value: string): string {
    for (const secret of [...this.values].sort((a, b) => b.length - a.length)) value = replaceForm(value, secret, MARK);
    return value;
  }
}

// Hides known credentials, then keeps at most `limit` characters without splitting a mark.
export function cut(text: string, limit: number, redactor: Redactor): { text: string; cut: boolean } {
  const hidden = redactor.text(text);
  if (hidden.length <= limit) return { text: hidden, cut: false };
  const mark = hidden.lastIndexOf(MARK, limit - 1);
  return { text: hidden.slice(0, mark !== -1 && mark + MARK.length > limit ? mark : limit), cut: true };
}

function responseInvalid(): never {
  throw new ToolError('UPSTREAM_INVALID', 'Unexpected server response', 'Check the selected server API version and operation', 1);
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function vendorRequest(profile: Profile, path: string, body: string | Buffer, token: string | undefined,
  headers: Record<string, string>, limits: { bytes: number; elapsedMs: number }) {
  const origin = new URL(profile.origin);
  const ca = profile.caFile ? await new PrivateFiles().read(profile.caFile, false) : undefined;
  return await new Promise<{ bytes: Buffer; contentType: string; status: number; retryAfter?: string; lastModified?: string }>((resolve, reject) => {
    const call = request(origin, {
      method: 'POST', path, ca, rejectUnauthorized: true,
      ...(profile.tlsServerName ? { servername: profile.tlsServerName,
        checkServerIdentity: (_hostname: string, certificate) => checkServerIdentity(profile.tlsServerName!, certificate) } : {}),
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body),
        ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(Math.max(1, Math.min(10000, limits.elapsedMs))),
    }, incoming => {
      const chunks: Buffer[] = [];
      let size = 0;
      incoming.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > limits.bytes) incoming.destroy(new ToolError('RESPONSE_LIMIT', 'Response exceeded the byte cap', 'Use narrower filters or raise --max-bytes within its bound', 1));
        else chunks.push(chunk);
      });
      incoming.once('error', reject);
      incoming.once('end', () => {
        if (!incoming.complete) { reject(new ToolError('TRANSFER_INCOMPLETE', 'Server response was interrupted', 'Retry the read; no result file was completed', 1)); return; }
        resolve({ bytes: Buffer.concat(chunks), contentType: incoming.headers['content-type']?.split(';')[0]?.trim() ?? '',
          status: incoming.statusCode ?? 0, ...(incoming.headers['retry-after'] ? { retryAfter: incoming.headers['retry-after'] } : {}),
          ...(incoming.headers['last-modified'] ? { lastModified: incoming.headers['last-modified'] } : {}) });
      });
    });
    call.once('error', reject);
    call.end(body);
  }).catch(error => {
    if (error instanceof ToolError) throw error;
    if (error instanceof Error && error.name === 'AbortError') throw new ToolError('READ_TIMEOUT', 'Read exceeded its elapsed time cap', 'Retry with narrower filters', 1);
    throw new ToolError('TRANSPORT_FAILED', 'Verified HTTPS request failed', 'Check origin, caFile and tlsServerName; certificate verification is required', 1);
  });
}

// Vendor refusal text is shown to the operator: strip control characters and bound the length.
// The vendor raises this exact message from its permission checks, which run before any change is applied.
export const accessDenied = (value: unknown): boolean => object(value) && value.status === 'error' && value.errorMessage === 'Access was denied.';

export function vendorMessage(value: Record<string, unknown>, redactor: Redactor): string | undefined {
  return typeof value.errorMessage === 'string' ? cut(redactor.text(value.errorMessage).replace(/[\x00-\x1f\x7f]+/g, ' ').trim(), 300, redactor).text || undefined : undefined;
}

export function checkStatus(value: unknown, redactor: Redactor): asserts value is Record<string, unknown> {
  if (!object(value) || typeof value.status !== 'string') responseInvalid();
  if (value.status === 'invalid-token') throw new ToolError('AUTH_REQUIRED', 'The selected credential has expired or is invalid', 'Supply a valid credential for the same profile', 1);
  if (value.status === '2fa-required') throw new ToolError('TWO_FACTOR_REQUIRED', 'The server requires a second authentication factor', 'Supply a previously authenticated credential', 1);
  if (value.status === 'error') {
    const message = vendorMessage(value, redactor);
    throw new ToolError('UPSTREAM_ERROR', `Server reported an operation failure${message ? `: ${message}` : ''}`, 'Check the selected identity and operation permissions', 1);
  }
  if (value.status !== 'ok') responseInvalid();
}

export async function vendorRead(profile: Profile, operation: 'status' | 'user session get', token: string | undefined, redactor: Redactor) {
  const path = operation === 'status' ? '/api/status' : '/api/user/session/get';
  const body = operation === 'status' ? '' : 'includeInfo=true';
  const response = await vendorRequest(profile, path, body, token, {}, { bytes: 1024 * 1024, elapsedMs: 10000 });
  if (response.status !== 200) throw new ToolError(response.status === 401 ? 'AUTH_REQUIRED' : response.status === 403 ? 'PERMISSION_DENIED'
    : response.status === 404 ? 'UNSUPPORTED_OPERATION' : response.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_HTTP',
    'Server rejected the request', 'Check the selected profile and server permissions', 1);
  if (response.contentType !== 'application/json') responseInvalid();
  const bytes = response.bytes;
  let value: unknown;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { responseInvalid(); }
  checkStatus(value, redactor);
  if (operation === 'status') {
    if (typeof value.server !== 'string' || typeof value.hasDefaultCredentials !== 'boolean' || typeof value.ssoEnabled !== 'boolean') responseInvalid();
    return { bytes, projection: { status: 'ok', server: value.server, hasDefaultCredentials: value.hasDefaultCredentials, ssoEnabled: value.ssoEnabled } };
  }
  if (typeof value.username !== 'string' || typeof value.token !== 'string' || !object(value.info) || typeof value.info.version !== 'string') responseInvalid();
  if ((profile.tokenKind === 'api' || value.tokenName !== undefined) && typeof value.tokenName !== 'string') responseInvalid();
  const permissions = value.info.permissions;
  if (!object(permissions)) responseInvalid();
  if (value.hasDnssecPrivateKeys !== undefined && typeof value.hasDnssecPrivateKeys !== 'boolean') responseInvalid();
  for (const permission of Object.values(permissions)) {
    if (!object(permission) || Object.values(permission).some(flag => typeof flag !== 'boolean')) responseInvalid();
  }
  return { bytes, projection: { status: 'ok', username: value.username,
    ...(value.tokenName !== undefined ? { tokenName: value.tokenName } : {}),
    ...(value.hasDnssecPrivateKeys !== undefined ? { hasDnssecPrivateKeys: value.hasDnssecPrivateKeys } : {}),
    info: { version: value.info.version, permissions } }, secret: value.token };
}

export async function saveResult(path: string, bytes: Buffer): Promise<void> {
  await new PrivateFiles().write(path, bytes);
}
