// src/features/personal/personalSlice.ts
import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { JobPreference, SoftSkillResult } from '@/types/preferences';
import type { CvAnalysis } from '@/types/report';
import { removeLastGameLog } from '../games/gameSlice';

/**
 * Informe ya generado. Tiene la misma forma con la que el servidor lo
 * guarda en la cuenta al terminar el análisis, más la fecha en que
 * se guardó en este dispositivo.
 */
export interface SavedReport {
  status: 'completado';
  report: unknown;
  generatedAt: string;
}

export interface PersonalState {
  // EV-01: identidad de sesión del registro. Todo el progreso, el CV y el
  // informe pertenecen a esta sesión; otra sesión nunca los hereda.
  sessionId?: string;
  contactKey?: string;
  firstName: string;
  lastName: string;
  email: string;
  whatsapp: string;
  dataConsent?: boolean;

  jobPreferences: string | JobPreference;
  workMode?: 'remoto' | 'presencial' | 'híbrido';
  availability?: 'mañana' | 'tarde' | 'completa';
  startDate?: 'inmediata' | '15_días' | '1_mes' | 'más_de_1_mes';
  willingToRelocate: boolean;
  hasDisabilityCert: boolean;
  gdprConsent?: boolean;

  cvFile: { fileName: string; fileContent: string } | null;
  /**
   * La persona eligió seguir sin currículum. Sin esta marca, quien no
   * subía CV no podía llegar nunca a su informe.
   */
  cvSkipped: boolean;
  /** Análisis estructurado del CV, si la cuenta lo guarda. */
  cvAnalysis: CvAnalysis | undefined;

  softSkills: SoftSkillResult[];

  report?: SavedReport;

  // Campo para marcar si los datos personales están completos
  completed: boolean;
}

// Estado inicial del slice
const initialState: PersonalState = {
  firstName: '',
  lastName: '',
  email: '',
  whatsapp: '',
  dataConsent: false,
  gdprConsent: false,

  jobPreferences: '',
  workMode: 'remoto',
  availability: 'completa',
  startDate: 'inmediata',

  willingToRelocate: false,
  hasDisabilityCert: false,

  cvFile: null,
  cvSkipped: false,
  cvAnalysis: undefined,

  softSkills: [],

  report: undefined,

  // Inicialmente los datos personales no están completos
  completed: false,
};

/**
 * ¿Hay un tipo de trabajo escrito? Las preferencias pueden venir como
 * objeto con áreas (lo que guarda el paso 2) o como texto (cuentas
 * más antiguas).
 * Es la única definición: la usan el registro, la sincronización y
 * la puerta de las rutas.
 */
export function hasJobPreferences(prefs: unknown): boolean {
  if (typeof prefs === 'string') return prefs.trim() !== '';
  if (!prefs || typeof prefs !== 'object') return false;
  const areas = (prefs as { areas?: unknown }).areas;
  return Array.isArray(areas) && typeof areas[0] === 'string' && areas[0].trim() !== '';
}

/**
 * EV-25: el registro está completo cuando hay nombre, apellidos y
 * preferencias laborales. Es la única definición de `completed`: se
 * recalcula desde los datos en vez de confiar en el flag guardado,
 * que en snapshots legacy o contaminados puede venir a false con
 * los datos completos (o a true sin ellos) y atrapar a la persona
 * en un bucle entre /games y el paso 1.
 */
export function computeRegistrationCompleted(
  p: Pick<PersonalState, 'firstName' | 'lastName' | 'jobPreferences'>,
): boolean {
  return Boolean(p.firstName?.trim() && p.lastName?.trim() && hasJobPreferences(p.jobPreferences));
}

/** Informe guardado válido, o undefined si lo recibido no lo es. */
export function asSavedReport(value: unknown): SavedReport | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Record<string, unknown>;
  if (candidate['status'] !== 'completado' || candidate['report'] == null) return undefined;
  return {
    status: 'completado',
    report: candidate['report'],
    generatedAt: typeof candidate['generatedAt'] === 'string' ? candidate['generatedAt'] : '',
  };
}

/** ¿Hay un informe generado y guardado? */
export function hasSavedReport(p: Pick<PersonalState, 'report'>): boolean {
  return p.report?.status === 'completado';
}

/**
 * ¿Está resuelto el paso del currículum? Con el documento en este
 * dispositivo, con un informe ya generado o habiendo elegido seguir
 * sin CV. Un nombre de archivo sin contenido (la cuenta no guarda
 * los documentos grandes) no cuenta: hay que volver a subirlo.
 */
export function isCvStepResolved(p: Pick<PersonalState, 'cvFile' | 'cvSkipped' | 'report'>): boolean {
  return Boolean(p.cvFile?.fileContent) || hasSavedReport(p) || p.cvSkipped === true;
}

// Campos de versiones anteriores que ya no existen. Pueden seguir
// llegando en lo guardado en el dispositivo o en la cuenta.
const LEGACY_FIELDS = ['logs', 'unlockedGames', 'accessibilitySettings'] as const;

/** Pone al día un estado guardado (en el dispositivo o en la cuenta). */
export function normalizePersonalState(candidate: PersonalState): PersonalState {
  const next: PersonalState = { ...candidate };
  for (const field of LEGACY_FIELDS) delete (next as unknown as Record<string, unknown>)[field];
  next.cvSkipped = next.cvSkipped === true;
  next.softSkills = Array.isArray(next.softSkills) ? next.softSkills : [];
  next.report = asSavedReport(next.report);
  // EV-25: `completed` nunca se hereda de lo guardado.
  next.completed = computeRegistrationCompleted(next);
  return next;
}

// Definición del slice
export const personalSlice = createSlice({
  name: 'personal',
  initialState,
  reducers: {
    // EV-15: hidrata el estado desde la cuenta (el servidor manda).
    hydratePersonalState(_state, action: PayloadAction<Partial<PersonalState>>) {
      return normalizePersonalState({ ...initialState, ...action.payload });
    },

    // EV-01: vincula el estado a la sesión creada en el registro
    startSession(state, action: PayloadAction<{ sessionId: string; contactKey: string }>) {
      state.sessionId = action.payload.sessionId;
      state.contactKey = action.payload.contactKey;
    },

    // Guarda datos personales
    saveContact(
      state,
      action: PayloadAction<
        Pick<PersonalState, 'firstName' | 'lastName' | 'email' | 'whatsapp'> & { dataConsent?: boolean }
      >
    ) {
      state.firstName = action.payload.firstName;
      state.lastName = action.payload.lastName;
      state.email = action.payload.email;
      state.whatsapp = action.payload.whatsapp;
      if (typeof action.payload.dataConsent === 'boolean') {
        state.dataConsent = action.payload.dataConsent;
      }
      state.completed = computeRegistrationCompleted(state);
    },

    // Guarda preferencias laborales
    savePreferences(
      state,
      action: PayloadAction<
        Pick<
          PersonalState,
          'jobPreferences' | 'workMode' | 'availability' | 'startDate' | 'willingToRelocate' | 'hasDisabilityCert' | 'gdprConsent'
        >
      >
    ) {
      const payload = action.payload;
      // Solo actualiza los campos de preferencias, nunca borra los de contacto
      state.jobPreferences = payload.jobPreferences;
      state.workMode = payload.workMode;
      state.availability = payload.availability;
      state.startDate = payload.startDate;
      state.willingToRelocate = payload.willingToRelocate;
      state.hasDisabilityCert = payload.hasDisabilityCert;
      if (typeof payload.gdprConsent === 'boolean') {
        state.gdprConsent = payload.gdprConsent;
      }
      state.completed = computeRegistrationCompleted(state);
    },

    // Guarda el currículum. Un documento distinto del que había deja
    // sin valor el informe hecho con el anterior.
    saveCV(state, action: PayloadAction<{ fileName: string; fileContent: string }>) {
      const same = state.cvFile !== null &&
        state.cvFile.fileName === action.payload.fileName &&
        state.cvFile.fileContent === action.payload.fileContent;
      state.cvFile = action.payload;
      state.cvSkipped = false;
      if (!same) {
        state.cvAnalysis = undefined;
        delete state.report;
      }
    },

    // Quita el currículum para elegir otro o seguir sin él.
    clearCV(state) {
      state.cvFile = null;
      state.cvAnalysis = undefined;
      state.cvSkipped = false;
      delete state.report;
    },

    // Seguir sin currículum.
    skipCV(state) {
      if (state.cvFile !== null) {
        // El informe que hubiera se hizo con ese documento.
        state.cvFile = null;
        state.cvAnalysis = undefined;
        delete state.report;
      }
      state.cvSkipped = true;
    },

    // Guarda habilidades blandas evaluadas
    saveSoftSkills(state, action: PayloadAction<SoftSkillResult[]>) {
      // Fusionar por nombre de habilidad para conservar el histórico de minijuegos
      const incoming = action.payload || [];
      const bySkill: Record<string, SoftSkillResult> = {};

      for (const existing of state.softSkills || []) {
        if (existing && existing.skill) {
          bySkill[existing.skill] = existing;
        }
      }

      // La entrada nueva sustituye a la anterior de esa competencia.
      // Antes se quedaba la de mayor puntuación, así que cambiar una
      // respuesta solo podía subir el resultado, nunca bajarlo.
      for (const s of incoming) {
        if (!s || !s.skill) continue;
        bySkill[s.skill] = s;
      }

      state.softSkills = Object.values(bySkill);
    },

    // Guarda el informe generado para no volver a pedirlo (y pagarlo)
    // cada vez que se abre la pantalla de resultados.
    saveReport: {
      reducer(state, action: PayloadAction<{ report: unknown; generatedAt: string }>) {
        state.report = {
          status: 'completado',
          report: action.payload.report,
          generatedAt: action.payload.generatedAt,
        };
      },
      prepare(report: unknown) {
        return { payload: { report, generatedAt: new Date().toISOString() } };
      },
    },

    clearReport(state) {
      delete state.report;
    },

    // Reinicia todo el estado
    resetPersonalState() {
      return initialState;
    },
  },
  extraReducers: (builder) => {
    // Cambiar una respuesta deja sin valor el informe hecho con la
    // anterior: se genera de nuevo al terminar.
    builder.addCase(removeLastGameLog, (state) => {
      delete state.report;
    });
  },
});

// Exportamos las acciones
export const {
  hydratePersonalState,
  startSession,
  saveContact,
  savePreferences,
  saveCV,
  clearCV,
  skipCV,
  saveSoftSkills,
  saveReport,
  clearReport,
  resetPersonalState,
} = personalSlice.actions;

// Exportamos el reducer
export default personalSlice.reducer;
