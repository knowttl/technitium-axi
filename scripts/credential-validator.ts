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
const generate = (typeof standaloneCode === 'function' ? standaloneCode : standaloneCode.default) as typeof standaloneCode.default;
const code = generate(ajv, { profile: 'profile', config: 'config' }).replace(/^"use strict";/, '');
const content = `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\n${code}\n`;
const destination = fileURLToPath(new URL('../dist/credential-validator.js', import.meta.url));
if (process.argv.includes('--check')) {
  if (await readFile(destination, 'utf8') !== content) throw new Error('Credential validator is stale; run npm run build');
} else {
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content);
}
