import test from 'node:test';
import assert from 'node:assert/strict';
import syncBaseReducer, { parseSyncBase, setSyncBase } from './syncBaseSlice.ts';
import { resetPersonalState, saveContact } from '../personal/personalSlice.ts';

const DIGESTS = { profile: 'a', preferences: 'b', cv: 'c', report: 'd', games: 'e' };
const BASE = { accountId: 'acc_a', version: 4, digests: DIGESTS };

test('parseSyncBase solo acepta una base con la forma esperada', () => {
  assert.deepEqual(parseSyncBase(BASE), BASE);
  assert.deepEqual(parseSyncBase({ ...BASE, sobra: true }), BASE);
  assert.equal(parseSyncBase(null), null);
  assert.equal(parseSyncBase(undefined), null);
  assert.equal(parseSyncBase('acc_a'), null);
  assert.equal(parseSyncBase({ ...BASE, accountId: '' }), null);
  assert.equal(parseSyncBase({ ...BASE, version: '4' }), null);
  assert.equal(parseSyncBase({ ...BASE, version: 4.5 }), null);
  assert.equal(parseSyncBase({ ...BASE, digests: null }), null);
  assert.equal(parseSyncBase({ ...BASE, digests: { ...DIGESTS, games: 7 } }), null);
});

test('la base se guarda, y se olvida al reiniciar la evaluación', () => {
  let state = syncBaseReducer(undefined, { type: '@@init' });
  assert.equal(state, null);
  state = syncBaseReducer(state, setSyncBase(BASE));
  assert.deepEqual(state, BASE);
  // Un cambio cualquiera de la evaluación no la toca.
  state = syncBaseReducer(state, saveContact({ firstName: 'Ana', lastName: 'Ruiz', email: '', whatsapp: '' }));
  assert.deepEqual(state, BASE);
  // Reiniciar sí: un estado vacío no debe parecer un cambio local
  // que subir encima de lo que guarda la cuenta.
  state = syncBaseReducer(state, resetPersonalState());
  assert.equal(state, null);
  assert.equal(syncBaseReducer(BASE, setSyncBase(null)), null);
});
