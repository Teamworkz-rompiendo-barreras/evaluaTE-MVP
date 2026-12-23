import test from 'node:test';
import assert from 'node:assert/strict';
import {
  personalSlice,
  saveSoftSkills,
  hydratePersonalState,
  saveContact,
  startSession,
  savePreferences,
  saveCV,
  clearCV,
  skipCV,
  saveReport,
  clearReport,
  computeRegistrationCompleted,
  hasJobPreferences,
  isCvStepResolved,
  normalizePersonalState,
} from './personalSlice.ts';
import { removeLastGameLog } from '../games/gameSlice.ts';
import { registrationResumePath } from '../../utils/registrationResume.ts';

const reduce = personalSlice.reducer;
const initial = () => personalSlice.getInitialState();
const CV = { fileName: 'cv.pdf', fileContent: 'data:application/pdf;base64,AAAA' };

test('saveSoftSkills: la entrada nueva sustituye a la anterior de esa competencia', () => {
  let state = reduce(initial(), saveSoftSkills([{ skill: 'Comunicación', score: 100, level: 'alto', confidence: 100 }]));
  state = reduce(state, saveSoftSkills([{ skill: 'Comunicación', score: 40, level: 'bajo', confidence: 40 }]));
  assert.equal(state.softSkills.length, 1);
  assert.equal(state.softSkills[0]?.score, 40);
});

// El informe generado se guarda: sin esto se volvía a pedir (y a
// pagar) cada vez que se abría la pantalla de resultados.

test('saveReport guarda el informe como completado y con fecha', () => {
  const before = Date.now();
  const state = reduce(initial(), saveReport({ resumen: 'ok' }));
  assert.equal(state.report?.status, 'completado');
  assert.deepEqual(state.report?.report, { resumen: 'ok' });
  const at = Date.parse(state.report?.generatedAt ?? '');
  assert.ok(at >= before && at <= Date.now());
  assert.equal(reduce(state, clearReport()).report, undefined);
});

test('cambiar una respuesta retira el informe guardado', () => {
  let state = reduce(initial(), saveReport({ resumen: 'ok' }));
  state = reduce(state, removeLastGameLog('toma-decisiones'));
  assert.equal(state.report, undefined);
});

test('saveCV: otro documento retira el informe; el mismo documento lo conserva', () => {
  let state = reduce(initial(), saveCV(CV));
  state = reduce(state, saveReport({ resumen: 'ok' }));
  state = reduce(state, saveCV({ ...CV }));
  assert.equal(state.report?.status, 'completado', 'guardar otra vez el mismo documento no cambia nada');
  state = reduce(state, saveCV({ fileName: 'otro.pdf', fileContent: 'data:application/pdf;base64,BBBB' }));
  assert.equal(state.report, undefined);
  assert.equal(state.cvFile?.fileName, 'otro.pdf');
});

test('saveCV anula «seguir sin currículum»', () => {
  let state = reduce(initial(), skipCV());
  assert.equal(state.cvSkipped, true);
  state = reduce(state, saveCV(CV));
  assert.equal(state.cvSkipped, false);
});

test('clearCV quita el documento, el informe y la marca de seguir sin CV', () => {
  let state = reduce(initial(), saveCV(CV));
  state = reduce(state, saveReport({ resumen: 'ok' }));
  state = reduce(state, clearCV());
  assert.equal(state.cvFile, null);
  assert.equal(state.report, undefined);
  assert.equal(state.cvSkipped, false);
});

test('skipCV marca el paso como resuelto; si había documento, lo quita con su informe', () => {
  let state = reduce(initial(), skipCV());
  assert.equal(state.cvSkipped, true);
  assert.equal(isCvStepResolved(state), true);
  // Sin documento previo, un informe ya hecho sin CV se conserva.
  state = reduce(state, saveReport({ resumen: 'sin cv' }));
  state = reduce(state, skipCV());
  assert.equal(state.report?.status, 'completado');
  // Con documento: el informe era de ese documento.
  let withCv = reduce(initial(), saveCV(CV));
  withCv = reduce(withCv, saveReport({ resumen: 'con cv' }));
  withCv = reduce(withCv, skipCV());
  assert.equal(withCv.cvFile, null);
  assert.equal(withCv.report, undefined);
  assert.equal(withCv.cvSkipped, true);
});

test('isCvStepResolved: un nombre de archivo sin contenido no resuelve el paso', () => {
  assert.equal(isCvStepResolved(initial()), false);
  assert.equal(isCvStepResolved({ ...initial(), cvFile: { fileName: 'cv.pdf', fileContent: '' } }), false);
  assert.equal(isCvStepResolved({ ...initial(), cvFile: CV }), true);
  assert.equal(isCvStepResolved({ ...initial(), cvSkipped: true }), true);
  assert.equal(
    isCvStepResolved({
      ...initial(),
      cvFile: { fileName: 'cv.pdf', fileContent: '' },
      report: { status: 'completado', report: {}, generatedAt: '' },
    }),
    true,
    'con el informe ya generado no hace falta volver a subir el documento',
  );
});

test('hydrate: cvSkipped viaja en lo guardado y un informe con otra forma se descarta', () => {
  const state = reduce(initial(), hydratePersonalState({
    firstName: 'Ana',
    cvSkipped: true,
    // Forma del informe local de versiones anteriores (sin status).
    report: { userId: '', employabilityScore: 70 },
    logs: [{ sceneId: 'x' }],
    unlockedGames: 3,
    accessibilitySettings: { fontScale: 120 },
  } as never));
  assert.equal(state.cvSkipped, true);
  assert.equal(state.report, undefined);
  assert.equal('logs' in state, false);
  assert.equal('unlockedGames' in state, false);
  assert.equal('accessibilitySettings' in state, false);
});

test('hydrate: el informe que guarda el servidor (sin fecha) se acepta', () => {
  const state = reduce(initial(), hydratePersonalState({
    report: { status: 'completado', report: { resumen: 'ok' } },
  } as never));
  assert.deepEqual(state.report, { status: 'completado', report: { resumen: 'ok' }, generatedAt: '' });
  assert.equal(normalizePersonalState({ ...initial(), cvSkipped: undefined as never }).cvSkipped, false);
});

test('hasJobPreferences entiende el objeto del paso 2 y el texto antiguo', () => {
  assert.equal(hasJobPreferences('Administración'), true);
  assert.equal(hasJobPreferences('   '), false);
  assert.equal(hasJobPreferences({ areas: ['Administración'] }), true);
  assert.equal(hasJobPreferences({ areas: ['  '] }), false);
  assert.equal(hasJobPreferences({ areas: [] }), false);
  assert.equal(hasJobPreferences({ areas: [42] }), false);
  assert.equal(hasJobPreferences(null), false);
  assert.equal(hasJobPreferences(undefined), false);
});

// EV-25: la hidratación recalcula `completed` desde los datos y
// nunca hereda el flag del snapshot (legacy o contaminado).

test('EV-25 hydrate: snapshot legacy con datos completos recalcula completed a true', () => {
  const state = personalSlice.reducer(personalSlice.getInitialState(), hydratePersonalState({
    completed: false,
    sessionId: 'legacy-usr-anterior',
    firstName: 'Prueba',
    lastName: 'Dos',
    whatsapp: '+34600000003',
    jobPreferences: { areas: ['Administración'], needs: [] },
  } as never));
  assert.equal(state.completed, true);
});

test('EV-25 hydrate: flag true sin datos no completa el registro', () => {
  const state = personalSlice.reducer(personalSlice.getInitialState(), hydratePersonalState({
    completed: true,
    sessionId: 'legacy-usr-anterior',
    firstName: '',
    lastName: '',
    jobPreferences: '',
  } as never));
  assert.equal(state.completed, false);
});

test('EV-25 hydrate: nombres sin preferencias dejan el registro incompleto', () => {
  const state = personalSlice.reducer(personalSlice.getInitialState(), hydratePersonalState({
    completed: true,
    firstName: 'Prueba',
    lastName: 'Dos',
    jobPreferences: '',
  } as never));
  assert.equal(state.completed, false);
  assert.equal(registrationResumePath(state), '/register/preferences');
});

test('EV-25 computeRegistrationCompleted exige nombre, apellidos y preferencias', () => {
  assert.equal(computeRegistrationCompleted({ firstName: 'Ana', lastName: 'Prueba', jobPreferences: 'Administración' }), true);
  assert.equal(computeRegistrationCompleted({ firstName: 'Ana', lastName: '', jobPreferences: 'Administración' }), false);
  assert.equal(computeRegistrationCompleted({ firstName: 'Ana', lastName: 'Prueba', jobPreferences: { areas: [] } as never }), false);
  assert.equal(computeRegistrationCompleted({ firstName: 'Ana', lastName: 'Prueba', jobPreferences: { areas: ['  '] } as never }), false);
});

// EV-25: la cuenta B con snapshot contaminado (sessionId ajeno,
// nombres vacíos) reanuda sin bucle: guardar el contacto la lleva
// al paso 2 y completar las preferencias la deja entrar en /games.

test('EV-25 flujo B: snapshot contaminado + paso 1 propio llega al paso 2 y completa', () => {
  let state = personalSlice.reducer(personalSlice.getInitialState(), hydratePersonalState({
    completed: false,
    sessionId: 'sesion-temporal-anterior',
    firstName: '',
    lastName: '',
    email: '',
    whatsapp: '',
    jobPreferences: '',
  } as never));
  assert.equal(state.completed, false);
  assert.equal(registrationResumePath(state), '/register/contact');

  state = personalSlice.reducer(state, saveContact({
    firstName: 'Prueba', lastName: 'Dos', email: '', whatsapp: '+34600000003', dataConsent: true,
  }));
  state = personalSlice.reducer(state, startSession({
    sessionId: 'acc_b', contactKey: 'whatsapp:+34600000003',
  }));

  // Con el contacto guardado, la reanudación es el paso 2 (la
  // guarda de preferencias exige nombre y apellidos: ya están).
  assert.equal(state.completed, false);
  assert.equal(registrationResumePath(state), '/register/preferences');

  state = personalSlice.reducer(state, savePreferences({
    jobPreferences: { areas: ['Administración'], needs: [] } as never,
    workMode: 'remoto',
    availability: 'completa',
    startDate: 'inmediata',
    willingToRelocate: false,
    hasDisabilityCert: false,
    gdprConsent: true,
  }));
  assert.equal(state.completed, true);
});
