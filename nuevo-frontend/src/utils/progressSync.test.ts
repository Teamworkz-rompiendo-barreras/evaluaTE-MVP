import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot, hydrateFromServer } from './progressSync.ts';
import type { ServerProgress } from './progressSync.ts';
import { personalSlice, saveContact, startSession } from '../features/personal/personalSlice.ts';

interface CapturedAction { type: string; payload?: Record<string, unknown> }

function captureDispatch() {
  const actions: CapturedAction[] = [];
  const dispatch = ((action: CapturedAction) => { actions.push(action); return action; }) as never;
  return { actions, dispatch };
}

function serverData(personal: Record<string, unknown>): ServerProgress {
  return {
    progress: { personal, completedGames: [] },
    cv: null,
    report: null,
    updated_at: null,
  };
}

function personalPayload(actions: CapturedAction[]): Record<string, unknown> {
  const action = actions.find((a) => a.type === 'personal/hydratePersonalState');
  assert.ok(action, 'debe despachar hydratePersonalState');
  return action.payload ?? {};
}

// EV-25: la identidad hidratada es la del token, no la del snapshot.

test('EV-25 hydrateFromServer normaliza sessionId y contactKey al titular del token', () => {
  const { actions, dispatch } = captureDispatch();
  hydrateFromServer(dispatch, serverData({
    sessionId: 'sesion-temporal-anterior',
    contactKey: 'whatsapp:+34600000002',
    firstName: 'Prueba',
    lastName: 'Dos',
    email: '',
    whatsapp: '+34600000003',
    completed: false,
  }), { accountId: 'acc_b' });
  const payload = personalPayload(actions);
  assert.equal(payload['sessionId'], 'acc_b');
  assert.equal(payload['contactKey'], 'whatsapp:+34600000003');
});

test('EV-25 hydrateFromServer conserva el contacto recién guardado si el snapshot viene vacío', () => {
  const { actions, dispatch } = captureDispatch();
  hydrateFromServer(dispatch, serverData({
    sessionId: 'sesion-temporal-anterior',
    firstName: '',
    lastName: '',
    email: '',
    whatsapp: '',
    completed: false,
  }), {
    accountId: 'acc_b',
    localPersonal: {
      sessionId: 'acc_b',
      firstName: 'Prueba',
      lastName: 'Dos',
      email: '',
      whatsapp: '+34600000003',
      dataConsent: true,
    },
  });
  const payload = personalPayload(actions);
  assert.equal(payload['firstName'], 'Prueba');
  assert.equal(payload['lastName'], 'Dos');
  assert.equal(payload['whatsapp'], '+34600000003');
  assert.equal(payload['dataConsent'], true);
  assert.equal(payload['sessionId'], 'acc_b');
  assert.equal(payload['contactKey'], 'whatsapp:+34600000003');
});

test('EV-25 hydrateFromServer no rellena desde otra identidad local (EV-23 intacto)', () => {
  const { actions, dispatch } = captureDispatch();
  hydrateFromServer(dispatch, serverData({
    sessionId: 'sesion-temporal-anterior',
    firstName: '',
    lastName: '',
    email: '',
    whatsapp: '',
    completed: false,
  }), {
    accountId: 'acc_b',
    localPersonal: {
      sessionId: 'acc_a',
      firstName: 'Prueba',
      lastName: 'Login',
      email: '',
      whatsapp: '+34600000002',
      dataConsent: true,
    },
  });
  const payload = personalPayload(actions);
  assert.equal(payload['firstName'], '');
  assert.equal(payload['whatsapp'], '');
  assert.equal(payload['sessionId'], 'acc_b');
});

test('EV-25 hydrateFromServer sin accountId no toca la identidad guardada', () => {
  const { actions, dispatch } = captureDispatch();
  hydrateFromServer(dispatch, serverData({
    sessionId: 'sesion-temporal-anterior',
    firstName: 'Prueba',
    lastName: 'Dos',
  }));
  const payload = personalPayload(actions);
  assert.equal(payload['sessionId'], 'sesion-temporal-anterior');
});

// EV-25: el snapshot que sube el paso 1 (PUT awaited antes de
// guardar el token) contiene el contacto y la identidad nuevos.

test('EV-25 buildSnapshot tras el paso 1 contiene contacto e identidad de la cuenta', () => {
  let personal = personalSlice.reducer(personalSlice.getInitialState(), saveContact({
    firstName: 'Prueba', lastName: 'Dos', email: '', whatsapp: '+34600000003', dataConsent: true,
  }));
  personal = personalSlice.reducer(personal, startSession({
    sessionId: 'acc_b', contactKey: 'whatsapp:+34600000003',
  }));
  const snapshot = buildSnapshot({
    personal,
    game: { completedGames: [] },
    progress: { completedGames: [] },
  } as never);
  const snapPersonal = snapshot.progress.personal as Record<string, unknown>;
  assert.equal(snapPersonal['firstName'], 'Prueba');
  assert.equal(snapPersonal['lastName'], 'Dos');
  assert.equal(snapPersonal['whatsapp'], '+34600000003');
  assert.equal(snapPersonal['sessionId'], 'acc_b');
});
