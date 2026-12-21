import test from 'node:test';
import assert from 'node:assert/strict';
import {
  markWhatsAppConfirmed,
  markWhatsAppSent,
  readStoredWhatsAppCode,
  resolveInitialWhatsAppPhase,
  storeWhatsAppCode,
  wasWhatsAppConfirmed,
  wasWhatsAppSent,
} from './whatsappVerificationState.ts';

function fakeStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
  };
}

const NUMBER = '+34600000004';

test('EV-31 remontar tras confirmar sigue mostrando «WhatsApp confirmado»', () => {
  const storage = fakeStorage();
  storeWhatsAppCode('EV-WD3Z4F', NUMBER, storage);
  markWhatsAppSent(NUMBER, storage);
  // La comprobación confirma: la marca se guarda antes de renovar
  // la sesión y el remontaje por resincronización la respeta.
  markWhatsAppConfirmed(NUMBER, storage);
  const phase = resolveInitialWhatsAppPhase({
    confirmed: wasWhatsAppConfirmed(NUMBER, storage),
    sent: wasWhatsAppSent(NUMBER, storage),
    hasStoredCode: Boolean(readStoredWhatsAppCode(NUMBER, storage)),
  });
  assert.equal(phase, 'confirmed');
});

test('EV-31 la marca de confirmado es por número: otro número no hereda el confirmado', () => {
  const storage = fakeStorage();
  markWhatsAppConfirmed(NUMBER, storage);
  assert.equal(wasWhatsAppConfirmed('+34600000009', storage), false);
  const phase = resolveInitialWhatsAppPhase({
    confirmed: wasWhatsAppConfirmed('+34600000009', storage),
    sent: wasWhatsAppSent('+34600000009', storage),
    hasStoredCode: Boolean(readStoredWhatsAppCode('+34600000009', storage)),
  });
  assert.equal(phase, 'loading');
});

test('EV-31 sin confirmado, «ya lo he enviado» arranca en pendiente y con código en listo', () => {
  const storage = fakeStorage();
  storeWhatsAppCode('EV-ABC123', NUMBER, storage);
  assert.equal(resolveInitialWhatsAppPhase({
    confirmed: false, sent: false, hasStoredCode: true,
  }), 'ready');
  markWhatsAppSent(NUMBER, storage);
  assert.equal(resolveInitialWhatsAppPhase({
    confirmed: wasWhatsAppConfirmed(NUMBER, storage),
    sent: wasWhatsAppSent(NUMBER, storage),
    hasStoredCode: Boolean(readStoredWhatsAppCode(NUMBER, storage)),
  }), 'pending');
});

test('EV-31 el código guardado sigue ligado a su número (EV-23)', () => {
  const storage = fakeStorage();
  storeWhatsAppCode('EV-ABC123', NUMBER, storage);
  assert.equal(readStoredWhatsAppCode(NUMBER, storage), 'EV-ABC123');
  assert.equal(readStoredWhatsAppCode('+34600000009', storage), null);
});
