import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dataUrlToBlob } from './dataUrl.ts';

test('dataUrlToBlob decodifica base64 y conserva el tipo', async () => {
  const blob = dataUrlToBlob('data:application/pdf;base64,JVBERi0xLjQK');
  assert.equal(blob.type, 'application/pdf');
  assert.equal(await blob.text(), '%PDF-1.4\n');
});

test('dataUrlToBlob conserva los bytes que no son texto', async () => {
  const blob = dataUrlToBlob('data:application/octet-stream;base64,AP+AfwE=');
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [0, 255, 128, 127, 1]);
});

test('dataUrlToBlob admite contenido sin base64', async () => {
  const blob = dataUrlToBlob('data:text/plain,hola%20mundo');
  assert.equal(blob.type, 'text/plain');
  assert.equal(await blob.text(), 'hola mundo');
});

test('dataUrlToBlob rechaza lo que no es una URL data:', () => {
  assert.throws(() => dataUrlToBlob('https://ejemplo.com/cv.pdf'));
  assert.throws(() => dataUrlToBlob('data:application/pdf;base64'));
});
