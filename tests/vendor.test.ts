import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decode, encode } from '@toon-format/toon';
import { Redactor } from '../dist/vendor.js';

for (const [format, serialize, parse] of [['JSON', JSON.stringify, JSON.parse], ['TOON', encode, decode]] satisfies [string, (value: unknown) => string, (text: string) => unknown][]) {
  test(`redacts selected and returned secrets in ${format} output`, () => {
    const redactor = new Redactor();
    const selected = 'SYNTHETIC-selected-"/+=canary';
    const returned = 'SYNTHETIC-returned-"/+=canary';
    redactor.add(selected);
    redactor.add(returned);
    const output = redactor.text(serialize!({ selected, returned,
      component: encodeURIComponent(returned), uri: encodeURI(returned) }));
    assert.deepEqual(parse!(output), { selected: '[REDACTED]', returned: '[REDACTED]',
      component: '[REDACTED]', uri: '[REDACTED]' });
  });

  test(`preserves nonsecret identity text in ${format} output`, () => {
    const redactor = new Redactor();
    redactor.add('SYNTHETIC-selected-canary');
    const identity = { username: 'AccountKey=example', tokenName: 'eyJexample.payload.signature' };
    assert.deepEqual(parse!(redactor.text(serialize!(identity))), identity);
  });
}

test('redacts selected secrets with percent escapes in lower or mixed case', () => {
  const redactor = new Redactor();
  const secret = 'SYNTHETIC-escape?"/>canary two';
  redactor.add(secret);
  let count = 0;
  const lower = encodeURIComponent(secret).replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase());
  const mixed = encodeURIComponent(secret).replace(/%[0-9A-F]{2}/g, (escape) => count++ % 2 ? escape.toLowerCase() : escape);
  const uri = encodeURI(secret).replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase());
  assert.match(mixed, /%[0-9A-F]{2}.*%[0-9a-f]{2}/);
  assert.equal(redactor.text(`a ${lower} b ${mixed} c ${uri} d path%2fother`), 'a [REDACTED] b [REDACTED] c [REDACTED] d path%2fother');
});
