import test from 'node:test';
import assert from 'node:assert/strict';
import { assessSnapshotIdentity, buildSnapshot, hydrateFromServer, mergeCvFile } from './progressSync.ts';
import type { ServerProgress } from './progressSync.ts';
import { personalSlice, saveContact, saveReport, skipCV, startSession } from '../features/personal/personalSlice.ts';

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
  }), { accountId: 'acc_b', accountContacts: { email: '', whatsapp: '+34600000003' } });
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
    accountContacts: { email: '', whatsapp: '+34600000003' },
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
  const result = hydrateFromServer(dispatch, serverData({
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
  // EV-32: el snapshot sin identidad no se hidrata ni se rellena
  // desde otra identidad: inicio limpio sin despachar nada.
  assert.equal(result.status, 'empty');
  assert.equal(actions.length, 0);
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

// EV-27: el sello de identidad solo se aplica con coherencia.

test('EV-27 assessSnapshotIdentity: propio, legacy propio y ajeno', () => {
  const own = { sessionId: 'acc_a', contactKey: 'whatsapp:+34600000002', whatsapp: '+34600000002', email: '' };
  assert.equal(assessSnapshotIdentity(own, 'acc_a', 'whatsapp:+34600000002'), 'own');
  // Caso B: sessionId ajeno pero contactKey propio → legacy propio.
  const legacyB = { sessionId: 'usr_temporal_123', contactKey: 'whatsapp:+34600000003', whatsapp: '+34600000003', email: '' };
  assert.equal(assessSnapshotIdentity(legacyB, 'acc_b', 'whatsapp:+34600000003'), 'legacy-own');
  const legacyB2 = { sessionId: 'acc_a', contactKey: 'whatsapp:+34600000003', whatsapp: '+34600000003', email: '' };
  assert.equal(assessSnapshotIdentity(legacyB2, 'acc_b', 'whatsapp:+34600000003'), 'legacy-own');
  // Snapshot de C en la cuenta de A → ajeno.
  const foreign = { sessionId: 'acc_c', contactKey: 'whatsapp:+34600000004', whatsapp: '+34600000004', email: '' };
  assert.equal(assessSnapshotIdentity(foreign, 'acc_a', 'whatsapp:+34600000002'), 'foreign');
  // Sin contacto comparable, un sessionId de otra cuenta es ajeno.
  assert.equal(assessSnapshotIdentity({ sessionId: 'acc_c' }, 'acc_a'), 'foreign');
  // Sin contacto comparable, sessionId temporal o ausente es legacy.
  assert.equal(assessSnapshotIdentity({ sessionId: 'sesion-temporal' }, 'acc_a'), 'legacy-own');
  assert.equal(assessSnapshotIdentity({}, 'acc_a'), 'legacy-own');
});

test('EV-27 hydrateFromServer con snapshot ajeno no despacha nada', () => {
  const { actions, dispatch } = captureDispatch();
  const result = hydrateFromServer(dispatch, serverData({
    sessionId: 'acc_c',
    contactKey: 'whatsapp:+34600000004',
    firstName: 'Prueba Tres',
    lastName: 'E2E',
    email: '',
    whatsapp: '+34600000004',
    completed: true,
  }), { accountId: 'acc_a', accountContactKey: 'whatsapp:+34600000002' });
  assert.equal(result.status, 'foreign');
  assert.equal(actions.length, 0);
});

test('EV-27 el relleno de huecos acepta contactKey coincidente con sessionId legacy', () => {
  const { actions, dispatch } = captureDispatch();
  hydrateFromServer(dispatch, serverData({
    sessionId: 'usr_temporal_123',
    firstName: '',
    lastName: '',
    email: '',
    whatsapp: '',
    completed: false,
  }), {
    accountId: 'acc_b',
    accountContactKey: 'whatsapp:+34600000003',
    localPersonal: {
      sessionId: 'usr_temporal_123',
      firstName: 'Prueba',
      lastName: 'Dos',
      email: '',
      whatsapp: '+34600000003',
      dataConsent: true,
    },
  });
  const payload = personalPayload(actions);
  assert.equal(payload['firstName'], 'Prueba');
  assert.equal(payload['whatsapp'], '+34600000003');
  assert.equal(payload['sessionId'], 'acc_b');
});

test('EV-27 el relleno de huecos rechaza contactKey de otra cuenta', () => {
  const { actions, dispatch } = captureDispatch();
  const result = hydrateFromServer(dispatch, serverData({
    sessionId: 'usr_temporal_123',
    firstName: '',
    lastName: '',
    email: '',
    whatsapp: '',
    completed: false,
  }), {
    accountId: 'acc_b',
    accountContactKey: 'whatsapp:+34600000003',
    localPersonal: {
      sessionId: 'usr_temporal_999',
      firstName: 'Prueba',
      lastName: 'Login',
      email: '',
      whatsapp: '+34600000002',
      dataConsent: true,
    },
  });
  // EV-32: el snapshot sin identidad no se hidrata ni se rellena
  // con datos de otra cuenta: inicio limpio sin despachar nada.
  assert.equal(result.status, 'empty');
  assert.equal(actions.length, 0);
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

test('EV-29 el relleno de huecos rechaza sessionId propio sellado sobre campos de otra cuenta', () => {
  const { actions, dispatch } = captureDispatch();
  const result = hydrateFromServer(dispatch, serverData({
    sessionId: 'acc_c',
    firstName: '',
    lastName: '',
    email: '',
    whatsapp: '',
    completed: false,
  }), {
    accountId: 'acc_c',
    accountContactKey: 'whatsapp:+34600000004',
    localPersonal: {
      // sessionId de C sellado sobre los campos de A: la
      // coherencia de contacto lo delata.
      sessionId: 'acc_c',
      firstName: 'Prueba Login',
      lastName: 'E2E',
      email: '',
      whatsapp: '+34600000002',
      dataConsent: true,
    },
  });
  // EV-32: sin relleno válido, el snapshot sin identidad es
  // inicio limpio: los campos de A nunca entran en la cuenta de C.
  assert.equal(result.status, 'empty');
  assert.equal(actions.length, 0, 'los campos de A no rellenan el snapshot de C');
});

// EV-32: renacer tras el borrado sin falsa recuperación.

test('EV-32 assessSnapshotIdentity: contactKey propio sin campos es legacy propio', () => {
  const legacy = { sessionId: 'acc_a', contactKey: 'whatsapp:+34600000003', email: '', whatsapp: '' };
  assert.equal(
    assessSnapshotIdentity(legacy, 'acc_b', 'whatsapp:+34600000003', { email: '', whatsapp: '+34600000003' }),
    'legacy-own',
  );
  const foreignKeyOnly = { sessionId: 'acc_a', contactKey: 'whatsapp:+34600000002', email: '', whatsapp: '' };
  assert.equal(
    assessSnapshotIdentity(foreignKeyOnly, 'acc_b', 'whatsapp:+34600000003', { email: '', whatsapp: '+34600000003' }),
    'foreign',
  );
});

test('EV-32 hydrateFromServer con snapshot sin identidad devuelve empty sin despachar', () => {
  const { actions, dispatch } = captureDispatch();
  const result = hydrateFromServer(dispatch, serverData({
    sessionId: 'acc_b',
    firstName: '',
    lastName: '',
    email: '',
    whatsapp: '',
    completed: false,
  }), { accountId: 'acc_b', accountContactKey: 'whatsapp:+34600000003', accountContacts: { email: '', whatsapp: '+34600000003' } });
  assert.equal(result.status, 'empty');
  assert.equal(actions.length, 0);
});

// EV-34: ninguna sesión muestra datos de otra cuenta. Un snapshot
// sellado con el sessionId de la cuenta pero con campos de otra
// persona no es propio por el sello: sin canales conocidos no se
// puede probar y no se hidrata; con canales conocidos es ajeno.

test('EV-34 snapshot sellado con datos de A en la fila de C no se hidrata sin canales conocidos', () => {
  const { actions, dispatch } = captureDispatch();
  const sealed = {
    sessionId: 'acc_c', contactKey: 'whatsapp:+34600000002',
    firstName: 'Prueba Login', lastName: 'E2E', email: '', whatsapp: '+34600000002',
    jobPreferences: 'Administración', completed: true,
  };
  assert.equal(assessSnapshotIdentity(sealed, 'acc_c'), 'unverified');
  const result = hydrateFromServer(dispatch, serverData(sealed), { accountId: 'acc_c' });
  assert.equal(result.status, 'unverified');
  assert.equal(actions.length, 0, 'ningún dato de A entra en la sesión de C');
});

test('EV-34 snapshot sellado con datos de A es ajeno cuando se conocen los canales de C', () => {
  const sealed = {
    sessionId: 'acc_c', contactKey: 'whatsapp:+34600000002',
    firstName: 'Prueba Login', lastName: 'E2E', email: '', whatsapp: '+34600000002',
    jobPreferences: 'Administración', completed: true,
  };
  assert.equal(
    assessSnapshotIdentity(sealed, 'acc_c', 'email:prueba-tres@ejemplo.invalid', {
      email: 'prueba-tres@ejemplo.invalid', whatsapp: '+34600000004',
    }),
    'foreign',
  );
});

test('EV-34 snapshot con nombre pero sin contacto probado no se hidrata como propio', () => {
  const { actions, dispatch } = captureDispatch();
  const result = hydrateFromServer(dispatch, serverData({
    sessionId: 'acc_c', firstName: 'Prueba Login', lastName: 'E2E',
    email: '', whatsapp: '', jobPreferences: 'Administración', completed: true,
  }), {
    accountId: 'acc_c',
    accountContacts: { email: 'prueba-tres@ejemplo.invalid', whatsapp: '+34600000004' },
  });
  assert.equal(result.status, 'foreign');
  assert.equal(actions.length, 0);
});

test('EV-34 el relleno de huecos no mezcla un canal local no probado en un snapshot propio', () => {
  const { actions, dispatch } = captureDispatch();
  const result = hydrateFromServer(dispatch, serverData({
    sessionId: 'acc_c', contactKey: 'whatsapp:+34600000004',
    firstName: 'Prueba Tres', lastName: 'E2E', email: '', whatsapp: '+34600000004',
    jobPreferences: 'Administración', completed: true,
  }), {
    accountId: 'acc_c',
    accountContacts: { email: '', whatsapp: '+34600000004' },
    localPersonal: {
      sessionId: 'acc_c', firstName: 'Prueba Tres', lastName: 'E2E',
      email: 'ajeno@ejemplo.invalid', whatsapp: '+34600000004', dataConsent: true,
    },
  });
  assert.equal(result.status, 'hydrated');
  const payload = personalPayload(actions);
  assert.equal(payload['email'], '', 'el correo no probado no entra en la cuenta');
  assert.equal(payload['whatsapp'], '+34600000004');
});

test('EV-32 el WhatsApp se compara por dígitos canónicos', async () => {
  const { contactsMatch, contactsContradict } = await import('./session.ts');
  const account = { email: '', whatsapp: '+34600000003' };
  assert.equal(contactsMatch({ email: '', whatsapp: '34600000003' }, account), true);
  assert.equal(contactsMatch({ email: '', whatsapp: '+34 600 000 003' }, account), true);
  assert.equal(contactsMatch({ email: '', whatsapp: '0034600000003' }, account), true);
  assert.equal(contactsContradict({ email: '', whatsapp: '34600000003' }, account), false);
  assert.equal(contactsContradict({ email: '', whatsapp: '+34600000004' }, account), true);
});

test('feedback 2026-12-22 el tipo de trabajo recién guardado sobrevive a la hidratación con snapshot del paso 1', () => {
  const { actions, dispatch } = captureDispatch();
  // Snapshot del servidor tras el paso 1: contacto, sin preferencias.
  const result = hydrateFromServer(dispatch, serverData({
    sessionId: 'acc_a', contactKey: 'email:prueba@ejemplo.invalid',
    firstName: 'Prueba', lastName: 'E2E', email: 'prueba@ejemplo.invalid', whatsapp: '',
    jobPreferences: '', workMode: 'remoto', availability: 'completa', startDate: 'inmediata',
    completed: false,
  }), {
    accountId: 'acc_a',
    accountContacts: { email: 'prueba@ejemplo.invalid', whatsapp: '' },
    // Estado local tras enviar el paso 2, aún sin subir (debounce).
    localPersonal: {
      sessionId: 'acc_a', firstName: 'Prueba', lastName: 'E2E',
      email: 'prueba@ejemplo.invalid', whatsapp: '', dataConsent: true,
      jobPreferences: { areas: ['Logística'], needs: [], willingToRelocate: false, hasDisabilityCert: false },
      workMode: 'presencial', availability: 'mañana', startDate: '15_días',
    },
  });
  assert.equal(result.status, 'hydrated');
  const payload = personalPayload(actions);
  assert.deepEqual(payload['jobPreferences'], { areas: ['Logística'], needs: [], willingToRelocate: false, hasDisabilityCert: false });
  assert.equal(payload['workMode'], 'presencial');
  assert.equal(payload['availability'], 'mañana');
  assert.equal(payload['startDate'], '15_días');
});

test('feedback 2026-12-22 las preferencias del servidor no se sustituyen por las locales', () => {
  const { actions, dispatch } = captureDispatch();
  hydrateFromServer(dispatch, serverData({
    sessionId: 'acc_a', contactKey: 'email:prueba@ejemplo.invalid',
    firstName: 'Prueba', lastName: 'E2E', email: 'prueba@ejemplo.invalid', whatsapp: '',
    jobPreferences: { areas: ['Administración'], needs: [] }, workMode: 'remoto',
    completed: true,
  }), {
    accountId: 'acc_a',
    accountContacts: { email: 'prueba@ejemplo.invalid', whatsapp: '' },
    localPersonal: {
      sessionId: 'acc_a', firstName: 'Prueba', lastName: 'E2E',
      email: 'prueba@ejemplo.invalid', whatsapp: '', dataConsent: true,
      jobPreferences: { areas: ['Logística'], needs: [], willingToRelocate: false, hasDisabilityCert: false }, workMode: 'presencial',
    },
  });
  const payload = personalPayload(actions);
  assert.deepEqual(payload['jobPreferences'], { areas: ['Administración'], needs: [] });
  assert.equal(payload['workMode'], 'remoto');
});

// El contenido del currículum que no cabe en la cuenta se queda en el
// dispositivo: la cuenta guarda solo el nombre.

const LOCAL_CV = { fileName: 'cv.pdf', fileContent: 'data:application/pdf;base64,AAAA' };

test('mergeCvFile conserva el contenido local cuando la cuenta solo trae el nombre del mismo documento', () => {
  assert.deepEqual(mergeCvFile({ fileName: 'cv.pdf', fileContent: '' }, LOCAL_CV), LOCAL_CV);
});

test('mergeCvFile: manda la cuenta si trae contenido, otro documento o ninguno', () => {
  const server = { fileName: 'cv.pdf', fileContent: 'data:application/pdf;base64,BBBB' };
  assert.deepEqual(mergeCvFile(server, LOCAL_CV), server);
  const other = { fileName: 'otro.pdf', fileContent: '' };
  assert.deepEqual(mergeCvFile(other, LOCAL_CV), other);
  assert.equal(mergeCvFile(null, LOCAL_CV), null, 'sin currículum en la cuenta no se resucita el local');
  assert.deepEqual(mergeCvFile({ fileName: 'cv.pdf', fileContent: '' }, null), { fileName: 'cv.pdf', fileContent: '' });
});

test('hydrateFromServer usa el currículum local solo si se le pasa (estado de la misma cuenta)', () => {
  const data: ServerProgress = {
    ...serverData({
      sessionId: 'acc_b', firstName: 'Prueba', lastName: 'Dos', email: '', whatsapp: '+34600000003',
    }),
    cv: { cvFile: { fileName: 'cv.pdf', fileContent: '' }, cvAnalysis: null },
  };
  const options = { accountId: 'acc_b', accountContacts: { email: '', whatsapp: '+34600000003' } };
  const withLocal = captureDispatch();
  hydrateFromServer(withLocal.dispatch, data, { ...options, localCvFile: LOCAL_CV });
  assert.deepEqual(personalPayload(withLocal.actions)['cvFile'], LOCAL_CV);
  const withoutLocal = captureDispatch();
  hydrateFromServer(withoutLocal.dispatch, data, options);
  assert.deepEqual(personalPayload(withoutLocal.actions)['cvFile'], { fileName: 'cv.pdf', fileContent: '' });
});

test('buildSnapshot lleva cvSkipped y el informe guardado', () => {
  let personal = personalSlice.getInitialState();
  personal = personalSlice.reducer(personal, skipCV());
  personal = personalSlice.reducer(personal, saveReport({ resumen: 'ok' }));
  const snapshot = buildSnapshot({
    personal,
    game: { currentGameId: null, completedGames: [], gameLogs: {}, softSkills: [] },
    progress: { completedGames: [] },
  } as never);
  assert.equal((snapshot.progress.personal as Record<string, unknown>)['cvSkipped'], true);
  assert.equal((snapshot.report as { status?: string } | null)?.status, 'completado');
  assert.equal('report' in snapshot.progress.personal, false, 'el informe va en su propia clave');
});
