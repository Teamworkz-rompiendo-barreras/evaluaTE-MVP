import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applySnapshot, assessSnapshotIdentity, buildSnapshot, classifyPutResponse, hasLocalChanges, hydrateFromServer,
  localChangesSince, mergeCvFile, mergeProgress, putTimeoutMs, sectionDigests, serverVersionOf,
} from './progressSync.ts';
import type { LocalChanges, ProgressSnapshot, ServerProgress } from './progressSync.ts';
import {
  personalSlice, resetPersonalState, saveContact, saveCV, savePreferences, saveReport, saveSoftSkills, skipCV,
  startSession,
} from '../features/personal/personalSlice.ts';
import gameReducer, { addGameLog, clearCurrentGame, completeGame, updateGameProgress } from '../features/games/gameSlice.ts';
import progressReducer from '../features/progress/progressSlice.ts';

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

// ---------------------------------------------------------------------------
// Concurrencia optimista: respuesta del PUT, huellas y fusión
// ---------------------------------------------------------------------------

test('classifyPutResponse distingue guardado, conflicto, rechazo y fallo', () => {
  assert.deepEqual(classifyPutResponse(200, { status: 'guardado', version: 7 }), { status: 'ok', version: 7 });
  // Servidor anterior al control de versiones: guardado sin versión.
  assert.deepEqual(classifyPutResponse(200, { status: 'guardado' }), { status: 'ok', version: null });
  assert.deepEqual(classifyPutResponse(200, null), { status: 'ok', version: null });
  assert.deepEqual(classifyPutResponse(409, { detail: 'La cuenta cambió.', version: 9 }), { status: 'conflict', version: 9 });
  // El 409 del token que borró los datos no trae versión.
  assert.deepEqual(classifyPutResponse(409, { detail: 'Esta sesión ya no puede guardar.' }), { status: 'rejected' });
  assert.deepEqual(classifyPutResponse(413, { detail: 'Demasiado grande.' }), { status: 'rejected' });
  assert.deepEqual(classifyPutResponse(422, { detail: 'No son tus datos.' }), { status: 'rejected' });
  for (const status of [401, 429, 500, 502, 503, 504]) {
    assert.deepEqual(classifyPutResponse(status, null), { status: 'failed' }, `estado ${status}`);
  }
  // Una versión que no es un entero no es una versión.
  assert.deepEqual(classifyPutResponse(200, { version: '7' }), { status: 'ok', version: null });
  assert.equal(serverVersionOf({ version: 3 }), 3);
  assert.equal(serverVersionOf({ version: 3.5 }), null);
  assert.equal(serverVersionOf({}), null);
  assert.equal(serverVersionOf(null), null);
});

test('putTimeoutMs crece con el tamaño del cuerpo y tiene tope', () => {
  assert.equal(putTimeoutMs(0), 12_000);
  assert.equal(putTimeoutMs(2_000), 13_000);
  assert.equal(putTimeoutMs(500_000), 32_000);
  assert.equal(putTimeoutMs(900_000), 48_000);
  assert.equal(putTimeoutMs(50_000_000), 60_000);
});

interface MiniState {
  personal: ReturnType<typeof personalSlice.getInitialState>;
  game: ReturnType<typeof gameReducer>;
  progress: ReturnType<typeof progressReducer>;
}

interface Device {
  state: MiniState;
  dispatch: (action: { type: string }) => void;
  snapshot: () => ProgressSnapshot;
}

/** Un dispositivo con los reducers reales, ya registrado como la cuenta A. */
function device(): Device {
  const state: MiniState = {
    personal: personalSlice.getInitialState(),
    game: gameReducer(undefined, { type: '@@init' }),
    progress: progressReducer(undefined, { type: '@@init' }),
  };
  const dispatch = (action: { type: string }) => {
    const slice = action.type.split('/')[0];
    if (slice === 'personal' || action.type === 'game/removeLastGameLog') {
      state.personal = personalSlice.reducer(state.personal, action as never);
    }
    if (slice === 'game') state.game = gameReducer(state.game, action as never);
    if (slice === 'progress') state.progress = progressReducer(state.progress, action as never);
  };
  dispatch(saveContact({ firstName: 'Ana', lastName: 'Ruiz', email: 'ana@ejemplo.invalid', whatsapp: '', dataConsent: true }));
  dispatch(startSession({ sessionId: 'acc_a', contactKey: 'email:ana@ejemplo.invalid' }));
  dispatch(savePreferences({
    jobPreferences: 'Administración', workMode: 'remoto', availability: 'completa',
    startDate: 'inmediata', willingToRelocate: false, hasDisabilityCert: false,
  }));
  return { state, dispatch, snapshot: () => buildSnapshot(state as never) };
}

function answer(d: Device, gameId: string, scene: number, at = '2026-12-23T10:00:00.000Z', option = 'a'): void {
  d.dispatch(addGameLog({
    gameId,
    log: {
      sceneId: `${gameId}-${scene}`, selectedOptionId: option, timeSpent: 1000,
      helpUsed: false, adaptations: [], timestamp: at as unknown as Date,
    },
  }));
}

/** Responde `answers` escenas y, si `done`, da la actividad por terminada. */
function play(d: Device, gameId: string, answers: number, done: boolean, at?: string): void {
  d.dispatch(updateGameProgress({ currentGameId: gameId }));
  for (let scene = d.state.game.gameLogs[gameId]?.length ?? 0; scene < answers; scene += 1) {
    answer(d, gameId, scene, at);
  }
  if (!done) return;
  d.dispatch(saveSoftSkills([{ skill: `skill-${gameId}`, score: 80, level: 'alto', confidence: 80 }]));
  d.dispatch(completeGame({
    gameId,
    softSkill: {
      id: gameId, name: `skill-${gameId}`, description: '', icon: '', color: '', gameId,
      level: 'alto', score: 80, confidence: 0.8, logs: d.state.game.gameLogs[gameId] ?? [],
    },
  }));
}

/** Lo que la cuenta guardaría si este dispositivo subiera su estado. */
function asServer(d: Device, version = 1): ServerProgress {
  const snapshot = JSON.parse(JSON.stringify(d.snapshot())) as ProgressSnapshot;
  return {
    progress: snapshot.progress as unknown as ServerProgress['progress'],
    cv: snapshot.cv,
    report: snapshot.report,
    updated_at: null,
    version,
  };
}

const NOTHING_CHANGED: LocalChanges = { profile: false, preferences: false, cv: false, report: false, games: false };

function gamesOf(snapshot: ProgressSnapshot) {
  return {
    completed: [...snapshot.progress.game.completedGames].sort(),
    logs: Object.fromEntries(
      Object.entries(snapshot.progress.game.gameLogs).map(([id, logs]) => [id, logs.length]).sort(),
    ),
    skills: snapshot.progress.game.softSkills.map((s) => s.id).sort(),
    personalSkills: (snapshot.progress.personal['softSkills'] as Array<{ skill: string }>).map((s) => s.skill).sort(),
  };
}

test('sectionDigests: abrir una actividad o adoptar la identidad no cuenta como cambio', () => {
  const d = device();
  play(d, 'empatia', 2, false);
  const base = sectionDigests(d.snapshot());
  d.dispatch(updateGameProgress({ currentGameId: 'creatividad' }));
  d.dispatch(startSession({ sessionId: 'acc_a', contactKey: 'email:otra-forma' }));
  assert.equal(hasLocalChanges(localChangesSince(d.snapshot(), base)), false);
  // Una respuesta nueva sí, y solo en las actividades.
  answer(d, 'empatia', 2);
  assert.deepEqual(localChangesSince(d.snapshot(), base), { ...NOTHING_CHANGED, games: true });
});

test('sectionDigests: cada parte se detecta por separado', () => {
  const d = device();
  const base = sectionDigests(d.snapshot());
  d.dispatch(saveContact({ firstName: 'Ana María', lastName: 'Ruiz', email: 'ana@ejemplo.invalid', whatsapp: '' }));
  assert.deepEqual(localChangesSince(d.snapshot(), base), { ...NOTHING_CHANGED, profile: true });
  d.dispatch(savePreferences({
    jobPreferences: 'Cocina', workMode: 'presencial', availability: 'tarde',
    startDate: 'inmediata', willingToRelocate: true, hasDisabilityCert: false,
  }));
  assert.deepEqual(localChangesSince(d.snapshot(), base), { ...NOTHING_CHANGED, profile: true, preferences: true });
  d.dispatch(saveCV({ fileName: 'cv.pdf', fileContent: 'data:application/pdf;base64,AAAA' }));
  d.dispatch(saveReport({ resumen: 'ok' }));
  assert.deepEqual(localChangesSince(d.snapshot(), base), {
    profile: true, preferences: true, cv: true, report: true, games: false,
  });
});

test('sectionDigests: no depende del orden de las claves ni de pasar por JSON', () => {
  const d = device();
  play(d, 'empatia', 3, true);
  const snapshot = d.snapshot();
  const roundTrip = JSON.parse(JSON.stringify(snapshot)) as ProgressSnapshot;
  const reversed = JSON.parse(JSON.stringify(snapshot)) as ProgressSnapshot;
  reversed.progress.personal = Object.fromEntries(Object.entries(reversed.progress.personal).reverse());
  assert.deepEqual(sectionDigests(roundTrip), sectionDigests(snapshot));
  assert.deepEqual(sectionDigests(reversed), sectionDigests(snapshot));
});

test('localChangesSince sin base: cuenta como cambio lo que aquí tiene contenido', () => {
  const d = device();
  assert.deepEqual(localChangesSince(d.snapshot(), null), {
    profile: true, preferences: true, cv: false, report: false, games: false,
  });
  play(d, 'empatia', 1, false);
  d.dispatch(skipCV());
  assert.deepEqual(localChangesSince(d.snapshot(), null), {
    profile: true, preferences: true, cv: true, report: false, games: true,
  });
});

test('mergeProgress: dispositivo atrasado y otro avanzado dan lo mismo en ambos órdenes', () => {
  // A se quedó con una actividad; B terminó dos más.
  const a = device();
  play(a, 'empatia', 3, true);
  const b = device();
  play(b, 'empatia', 3, true);
  play(b, 'creatividad', 4, true);
  play(b, 'liderazgo', 2, false);
  // A atrasado sube contra la cuenta que dejó B.
  const fromA = mergeProgress(a.snapshot(), asServer(b), NOTHING_CHANGED);
  // B avanzado sube contra la cuenta que dejó A.
  const fromB = mergeProgress(b.snapshot(), asServer(a), { ...NOTHING_CHANGED, games: true });
  const expected = {
    completed: ['creatividad', 'empatia'],
    logs: { creatividad: 4, empatia: 3, liderazgo: 2 },
    skills: ['creatividad', 'empatia'],
    personalSkills: ['skill-creatividad', 'skill-empatia'],
  };
  assert.deepEqual(gamesOf(fromA), expected);
  assert.deepEqual(gamesOf(fromB), expected);
});

test('mergeProgress: actividades distintas en cada lado se suman', () => {
  const a = device();
  play(a, 'empatia', 3, true);
  const b = device();
  play(b, 'creatividad', 4, true);
  const merged = mergeProgress(a.snapshot(), asServer(b), { ...NOTHING_CHANGED, games: true });
  assert.deepEqual(gamesOf(merged), {
    completed: ['creatividad', 'empatia'],
    logs: { creatividad: 4, empatia: 3 },
    skills: ['creatividad', 'empatia'],
    personalSkills: ['skill-creatividad', 'skill-empatia'],
  });
});

test('mergeProgress: la misma actividad a medias en los dos lados: gana la que tiene más respuestas', () => {
  const a = device();
  play(a, 'empatia', 2, false);
  const b = device();
  play(b, 'empatia', 4, false);
  assert.equal(mergeProgress(a.snapshot(), asServer(b), { ...NOTHING_CHANGED, games: true }).progress.game.gameLogs['empatia']?.length, 4);
  assert.equal(mergeProgress(b.snapshot(), asServer(a), { ...NOTHING_CHANGED, games: true }).progress.game.gameLogs['empatia']?.length, 4);
});

test('mergeProgress: la actividad terminada gana a la que sigue a medias', () => {
  const done = device();
  play(done, 'empatia', 3, true);
  const half = device();
  play(half, 'empatia', 5, false);
  for (const [local, server] of [[done, half], [half, done]] as const) {
    const merged = mergeProgress(local.snapshot(), asServer(server), { ...NOTHING_CHANGED, games: true });
    assert.deepEqual(merged.progress.game.completedGames, ['empatia']);
    assert.equal(merged.progress.game.gameLogs['empatia']?.length, 3);
    assert.deepEqual(gamesOf(merged).personalSkills, ['skill-empatia']);
  }
});

test('mergeProgress: a igualdad de respuestas gana la más reciente y, si no decide, la cuenta', () => {
  const older = device();
  play(older, 'empatia', 2, false, '2026-12-23T10:00:00.000Z');
  const newer = device();
  answer(newer, 'empatia', 0, '2026-12-23T10:00:00.000Z', 'a');
  answer(newer, 'empatia', 1, '2026-12-23T11:00:00.000Z', 'b');
  const lastOption = (s: ProgressSnapshot) => s.progress.game.gameLogs['empatia']?.[1]?.selectedOptionId;
  assert.equal(lastOption(mergeProgress(older.snapshot(), asServer(newer), NOTHING_CHANGED)), 'b');
  assert.equal(lastOption(mergeProgress(newer.snapshot(), asServer(older), NOTHING_CHANGED)), 'b');
  // Mismo número y misma hora: se queda lo que ya guarda la cuenta.
  const twin = device();
  answer(twin, 'empatia', 0, '2026-12-23T10:00:00.000Z', 'a');
  answer(twin, 'empatia', 1, '2026-12-23T10:00:00.000Z', 'c');
  assert.equal(lastOption(mergeProgress(twin.snapshot(), asServer(older), NOTHING_CHANGED)), 'a');
});

test('mergeProgress: recupera las respuestas de la copia de la competencia si gameLogs vino vacío', () => {
  const a = device();
  play(a, 'creatividad', 1, false);
  const b = device();
  play(b, 'empatia', 3, true);
  const server = asServer(b);
  (server.progress?.game as { gameLogs: Record<string, unknown> }).gameLogs = {};
  const merged = mergeProgress(a.snapshot(), server, { ...NOTHING_CHANGED, games: true });
  assert.equal(merged.progress.game.gameLogs['empatia']?.length, 3);
  assert.equal(merged.progress.game.gameLogs['creatividad']?.length, 1);
});

test('mergeProgress: datos personales y preferencias: lo de aquí solo si cambió aquí', () => {
  const local = device();
  const server = device();
  server.dispatch(saveContact({ firstName: 'Ana', lastName: 'Ruiz López', email: 'ana@ejemplo.invalid', whatsapp: '+34600000002' }));
  server.dispatch(savePreferences({
    jobPreferences: 'Cocina', workMode: 'presencial', availability: 'tarde',
    startDate: '1_mes', willingToRelocate: true, hasDisabilityCert: true,
  }));
  // Nada cambió aquí: manda la cuenta.
  const fromServer = mergeProgress(local.snapshot(), asServer(server), NOTHING_CHANGED).progress.personal;
  assert.equal(fromServer['lastName'], 'Ruiz López');
  assert.equal(fromServer['whatsapp'], '+34600000002');
  assert.equal(fromServer['jobPreferences'], 'Cocina');
  assert.equal(fromServer['workMode'], 'presencial');
  assert.equal(fromServer['willingToRelocate'], true);
  // Cambió aquí solo el perfil: el perfil es el de aquí y las
  // preferencias, las de la cuenta.
  const mixed = mergeProgress(local.snapshot(), asServer(server), { ...NOTHING_CHANGED, profile: true }).progress.personal;
  assert.equal(mixed['lastName'], 'Ruiz');
  assert.equal(mixed['whatsapp'], '');
  assert.equal(mixed['jobPreferences'], 'Cocina');
  // Y al revés.
  const prefs = mergeProgress(local.snapshot(), asServer(server), { ...NOTHING_CHANGED, preferences: true }).progress.personal;
  assert.equal(prefs['lastName'], 'Ruiz López');
  assert.equal(prefs['jobPreferences'], 'Administración');
  assert.equal(prefs['workMode'], 'remoto');
});

test('mergeProgress: la identidad es la de aquí y una cuenta sin datos no vacía los de aquí', () => {
  const local = device();
  const server = device();
  server.dispatch(resetPersonalState());
  server.dispatch(startSession({ sessionId: 'sesion-vieja', contactKey: '' }));
  const merged = mergeProgress(local.snapshot(), asServer(server), NOTHING_CHANGED).progress.personal;
  assert.equal(merged['sessionId'], 'acc_a');
  assert.equal(merged['firstName'], 'Ana');
  assert.equal(merged['email'], 'ana@ejemplo.invalid');
  assert.equal(merged['contactKey'], 'email:ana@ejemplo.invalid');
  // Las preferencias de aquí rellenan el hueco de la cuenta.
  assert.equal(merged['jobPreferences'], 'Administración');
  assert.equal(merged['completed'], true);
});

test('mergeProgress: currículum: lo de aquí solo si cambió aquí, sin perder el contenido local', () => {
  const local = device();
  local.dispatch(saveCV({ fileName: 'viejo.pdf', fileContent: 'data:application/pdf;base64,VIEJO' }));
  const server = device();
  server.dispatch(saveCV({ fileName: 'nuevo.pdf', fileContent: 'data:application/pdf;base64,NUEVO' }));
  assert.equal(mergeProgress(local.snapshot(), asServer(server), NOTHING_CHANGED).cv.cvFile?.fileName, 'nuevo.pdf');
  assert.equal(mergeProgress(local.snapshot(), asServer(server), { ...NOTHING_CHANGED, cv: true }).cv.cvFile?.fileName, 'viejo.pdf');
  // La cuenta solo guarda el nombre del mismo documento: se conserva
  // el contenido que hay aquí.
  const nameOnly = asServer(local);
  nameOnly.cv = { cvFile: { fileName: 'viejo.pdf', fileContent: '' }, cvAnalysis: null };
  assert.equal(
    mergeProgress(local.snapshot(), nameOnly, NOTHING_CHANGED).cv.cvFile?.fileContent,
    'data:application/pdf;base64,VIEJO',
  );
  // «Seguir sin currículum» viaja con el currículum.
  const skipped = device();
  skipped.dispatch(skipCV());
  assert.equal(mergeProgress(local.snapshot(), asServer(skipped), NOTHING_CHANGED).progress.personal['cvSkipped'], true);
  assert.equal(mergeProgress(local.snapshot(), asServer(skipped), NOTHING_CHANGED).cv.cvFile, null);
  assert.equal(mergeProgress(local.snapshot(), asServer(skipped), { ...NOTHING_CHANGED, cv: true }).progress.personal['cvSkipped'], false);
});

test('mergeProgress: informe presente solo en un lado', () => {
  const withReport = device();
  play(withReport, 'empatia', 3, true);
  withReport.dispatch(saveReport({ resumen: 'informe' }));
  const without = device();
  play(without, 'empatia', 3, true);
  // La cuenta lo tiene y aquí no se tocó: llega.
  const arrives = mergeProgress(without.snapshot(), asServer(withReport), NOTHING_CHANGED);
  assert.equal((arrives.report as { status?: string } | null)?.status, 'completado');
  // Aquí se acaba de generar y la cuenta no lo tiene: se conserva.
  const kept = mergeProgress(withReport.snapshot(), asServer(without), { ...NOTHING_CHANGED, report: true });
  assert.equal((kept.report as { status?: string } | null)?.status, 'completado');
  // Aquí no cambió (lo tenía de antes) y la cuenta ya no: se retira.
  assert.equal(mergeProgress(withReport.snapshot(), asServer(without), NOTHING_CHANGED).report, null);
  // Aquí se retiró a propósito (cambió): no vuelve el de la cuenta.
  assert.equal(mergeProgress(without.snapshot(), asServer(withReport), { ...NOTHING_CHANGED, report: true }).report, null);
});

test('mergeProgress: el informe de la cuenta no vale si aquí ganan otras respuestas u otro currículum', () => {
  const server = device();
  play(server, 'empatia', 3, true);
  server.dispatch(saveReport({ resumen: 'informe' }));
  // Aquí hay una actividad más terminada: el informe se hizo sin ella.
  const ahead = device();
  play(ahead, 'empatia', 3, true);
  play(ahead, 'creatividad', 2, true);
  assert.equal(mergeProgress(ahead.snapshot(), asServer(server), { ...NOTHING_CHANGED, games: true }).report, null);
  // Aquí cambió el currículum.
  const otherCv = device();
  play(otherCv, 'empatia', 3, true);
  otherCv.dispatch(saveCV({ fileName: 'otro.pdf', fileContent: 'data:application/pdf;base64,OTRO' }));
  assert.equal(mergeProgress(otherCv.snapshot(), asServer(server), { ...NOTHING_CHANGED, cv: true }).report, null);
});

test('mergeProgress: la actividad abierta es la de este dispositivo', () => {
  const local = device();
  play(local, 'empatia', 1, false);
  const server = device();
  play(server, 'creatividad', 4, true);
  const merged = mergeProgress(local.snapshot(), asServer(server), NOTHING_CHANGED);
  assert.equal(merged.progress.game.currentGameId, 'empatia');
  local.dispatch(clearCurrentGame());
  assert.equal(mergeProgress(local.snapshot(), asServer(server), NOTHING_CHANGED).progress.game.currentGameId, null);
});

test('mergeProgress: es pura y aguanta una cuenta sin progreso o con formas raras', () => {
  const local = device();
  play(local, 'empatia', 2, false);
  const server = device();
  play(server, 'creatividad', 4, true);
  const localSnapshot = local.snapshot();
  const serverData = asServer(server);
  const localBefore = JSON.stringify(localSnapshot);
  const serverBefore = JSON.stringify(serverData);
  mergeProgress(localSnapshot, serverData, { ...NOTHING_CHANGED, games: true });
  assert.equal(JSON.stringify(localSnapshot), localBefore);
  assert.equal(JSON.stringify(serverData), serverBefore);
  // Sin progreso en la cuenta: queda lo de aquí.
  assert.equal(
    mergeProgress(localSnapshot, { progress: null, cv: null, report: null, updated_at: null }, NOTHING_CHANGED),
    localSnapshot,
  );
  // Formas que no son las de hoy no rompen la fusión.
  const odd: ServerProgress = {
    progress: {
      personal: { firstName: 'Ana', email: 'ana@ejemplo.invalid', softSkills: 'x' },
      game: { completedGames: 'no', gameLogs: [], softSkills: [null, 3] },
      completedGames: undefined,
    },
    cv: null, report: null, updated_at: null,
  };
  const merged = mergeProgress(localSnapshot, odd, { ...NOTHING_CHANGED, games: true });
  assert.equal(merged.progress.game.gameLogs['empatia']?.length, 2);
  assert.deepEqual(merged.progress.game.completedGames, []);
});

test('applySnapshot deja el estado local igual que el snapshot fundido', () => {
  const local = device();
  play(local, 'empatia', 2, false);
  const server = device();
  play(server, 'creatividad', 4, true);
  play(server, 'empatia', 3, true);
  server.dispatch(saveReport({ resumen: 'informe' }));
  const merged = mergeProgress(local.snapshot(), asServer(server), NOTHING_CHANGED);
  applySnapshot(local.dispatch as never, merged);
  assert.deepEqual(gamesOf(local.snapshot()), gamesOf(merged));
  assert.equal(local.state.personal.sessionId, 'acc_a');
  assert.equal(local.state.personal.report?.status, 'completado');
  assert.equal(local.state.game.currentGameId, 'empatia');
});
