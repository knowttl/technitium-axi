import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import standaloneCode from 'ajv/dist/standalone/index.js';

const profileName = '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$';
const schema = JSON.parse(await readFile(new URL('../axi-credential.schema.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const ajv = new Ajv({ strict: true, code: { source: true, esm: true } });
ajv.addKeyword({ keyword: 'x-secret', schemaType: 'boolean' });
ajv.addSchema(schema, 'profile');
ajv.addSchema({
  type: 'object',
  additionalProperties: false,
  required: ['version', 'profiles'],
  properties: {
    version: { const: 1 },
    defaultProfile: { type: 'string', pattern: profileName },
    profiles: { type: 'object', propertyNames: { pattern: profileName }, additionalProperties: { $ref: 'profile' } },
  },
}, 'config');
const ucs2lengthHelper = `function ucs2length(str) {
  const len = str.length;
  let length = 0;
  let pos = 0;
  let value;
  while (pos < len) {
    length++;
    value = str.charCodeAt(pos++);
    if (value >= 0xd800 && value <= 0xdbff && pos < len) {
      value = str.charCodeAt(pos);
      if ((value & 0xfc00) === 0xdc00) pos++;
    }
  }
  return length;
}`;
const generate = (typeof standaloneCode === 'function' ? standaloneCode : standaloneCode.default) as typeof standaloneCode.default;
const rawCode = generate(ajv, { profile: 'profile', config: 'config' }).replace(/^"use strict";/, '');
const code = rawCode.replaceAll('require("ajv/dist/runtime/ucs2length").default', 'ucs2length');
if (/\brequire\s*\(|from\s+['"]ajv/.test(code)) {
  throw new Error('Generated credential validator still references runtime require or ajv');
}
const content = `${ucs2lengthHelper}\n${code}\n`;
const sourceDestination = fileURLToPath(new URL('../src/credential-validator.js', import.meta.url));
const distDestination = fileURLToPath(new URL('../dist/credential-validator.js', import.meta.url));
if (process.argv.includes('--check')) {
  let current: string;
  try {
    current = await readFile(sourceDestination, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('Credential validator is missing; run npm run build');
    }
    throw error;
  }
  if (current !== content) throw new Error('Credential validator is stale; run npm run build');
  try {
    if (await readFile(distDestination, 'utf8') !== content) {
      throw new Error('Built credential validator is stale; run npm run build');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await mkdir(dirname(distDestination), { recursive: true });
    await writeFile(distDestination, content);
  }
} else {
  await mkdir(dirname(sourceDestination), { recursive: true });
  await writeFile(sourceDestination, content);
  await mkdir(dirname(distDestination), { recursive: true });
  await writeFile(distDestination, content);
}
