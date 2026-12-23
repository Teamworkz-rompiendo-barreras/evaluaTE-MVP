import test from 'node:test';
import assert from 'node:assert/strict';
import { chunks } from './speech.ts';

test('chunks: no pierde texto y respeta el tope', () => {
  const text = 'Primera frase. Segunda frase, bastante más larga que la primera. '.repeat(10) + 'sin punto final';
  const parts = chunks(text, 80);
  assert.equal(parts.join(' '), text.replace(/\s+/g, ' ').trim());
  assert.ok(parts.every((part) => part.length <= 80));
});
