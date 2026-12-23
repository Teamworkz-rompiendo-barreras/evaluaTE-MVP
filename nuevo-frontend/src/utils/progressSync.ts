/**
 * EV-15: sincronización del progreso con la cuenta.
 *
 * El servidor guarda {progress, cv, report} por cuenta. Al acceder,
 * el servidor manda si tiene datos; los cambios locales se guardan
 * con PUT /api/progress (debounce en AuthContext).
 */
import type { AppDispatch, RootState } from '../app/store';
import {
  computeRegistrationCompleted, hasJobPreferences, hydratePersonalState,
} from '../features/personal/personalSlice';
import type { PersonalState } from '../features/personal/personalSlice';
import { hydrateGameState } from '../features/games/gameSlice';
import type { GameState } from '../features/games/gameSlice';
import { restoreGameLogs } from '../features/games/gameLogsRecovery';
import { hydrateProgressState } from '../features/progress/progressSlice';
import type { SectionDigests } from '../features/progress/syncBaseSlice';
import type { GameLog, SoftSkill } from '../types/game';
import { contactKeyFor, contactsContradict, contactsMatch, normalizeContacts } from './session';
import type { AccountContacts } from './session';

export interface ServerProgress {
  progress: {
    personal?: Record<string, unknown>;
    game?: Record<string, unknown>;
    completedGames?: string[];
  } | null;
  cv: {
    cvFile?: { fileName: string; fileContent: string } | null;
    cvAnalysis?: unknown;
  } | null;
  report: unknown;
  updated_at: string | null;
  /**
   * Número de versión de lo guardado en la cuenta: sube con cada
   * guardado. Falta en servidores anteriores al control de versiones.
   */
  version?: number | null;
}

/** Versión del servidor, o null si la respuesta no la trae. */
export function serverVersionOf(data: { version?: unknown } | null | undefined): number | null {
  const version = data?.version;
  return typeof version === 'number' && Number.isInteger(version) ? version : null;
}

const MAX_PAYLOAD_BYTES = 900_000;

export function buildSnapshot(state: RootState) {
  const personal = state.personal as unknown as Record<string, unknown>;
  const { cvFile, cvAnalysis, report, ...personalRest } = personal;
  const snapshot = {
    progress: {
      personal: personalRest,
      game: state.game,
      completedGames: state.progress.completedGames,
    },
    cv: {
      cvFile: (cvFile as { fileName: string; fileContent: string } | null) ?? null,
      cvAnalysis: cvAnalysis ?? null,
    },
    report: report ?? null,
  };
  // El servidor admite 1 MB: si el CV en base64 no cabe, se guarda solo
  // su nombre (la persona podrá volver a subirlo; el análisis se conserva).
  if (JSON.stringify(snapshot).length > MAX_PAYLOAD_BYTES && snapshot.cv.cvFile) {
    snapshot.cv.cvFile = { fileName: snapshot.cv.cvFile.fileName, fileContent: '' };
  }
  return snapshot;
}

export type ProgressSnapshot = ReturnType<typeof buildSnapshot>;

/**
 * Cuerpo de PUT /api/progress. El servidor conserva las claves que
 * faltan: `cv` se omite cuando la cuenta ya guarda ese mismo
 * currículum (es la parte que más pesa y la que hacía fallar las
 * subidas lentas). Con `base_version`, el servidor rechaza con 409 el
 * guardado si la cuenta ya no está en esa versión.
 */
export interface ProgressPutBody {
  progress: ProgressSnapshot['progress'];
  cv?: ProgressSnapshot['cv'];
  report: ProgressSnapshot['report'];
  base_version?: number;
}

/**
 * Resultado de una subida:
 * - `ok`: guardado; `version` es la nueva (null si el servidor no la da).
 * - `conflict`: 409 con versión, la cuenta cambió desde la versión base.
 * - `rejected`: el servidor no acepta estos datos (409 sin versión,
 *   400, 413, 422): repetir la misma subida no sirve.
 * - `failed`: no se sabe (red, límite de tiempo, 5xx, 401): los datos
 *   locales siguen siendo válidos y se reintenta.
 */
export type PutResult =
  | { status: 'ok'; version: number | null }
  | { status: 'conflict'; version: number | null }
  | { status: 'rejected' }
  | { status: 'failed' };

/** Clasifica la respuesta HTTP de PUT /api/progress. */
export function classifyPutResponse(status: number, body: unknown): PutResult {
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const version = serverVersionOf(record);
  if (status >= 200 && status < 300) return { status: 'ok', version };
  // El 409 de versión trae la versión actual; el del token que borró
  // los datos no la trae y no tiene arreglo reintentando.
  if (status === 409) return version !== null ? { status: 'conflict', version } : { status: 'rejected' };
  if (status === 400 || status === 413 || status === 422) return { status: 'rejected' };
  return { status: 'failed' };
}

/**
 * Límite de tiempo de una subida según su tamaño: 12 s y un segundo
 * más por cada 25 KB, hasta un minuto. Con el límite fijo de 12 s, un
 * currículum de varios cientos de KB no llegaba a subir por una
 * conexión lenta y el guardado fallaba siempre.
 */
export function putTimeoutMs(bodyLength: number): number {
  return Math.min(60_000, 12_000 + Math.ceil(Math.max(0, bodyLength) / 25_000) * 1000);
}

export function hasMeaningfulLocalData(state: RootState): boolean {
  return Boolean(
    state.personal.firstName ||
    state.game.completedGames.length > 0 ||
    state.personal.report,
  );
}

export interface HydrateOptions {
  /** Id de la cuenta titular del token (sub). */
  accountId?: string;
  /** Contacto de la cuenta según /api/auth/me, en formato contactKey. */
  accountContactKey?: string;
  /**
   * EV-30: canales de la cuenta según /api/auth/me. La coherencia
   * se compara canal a canal: una cuenta con correo y WhatsApp
   * no debe rechazar su propio snapshot enviado solo por uno de
   * los canales (la clave única prefiere el correo).
   */
  accountContacts?: AccountContacts;
  /** Estado personal local previo a la hidratación. */
  localPersonal?: Pick<
    PersonalState,
    'sessionId' | 'contactKey' | 'firstName' | 'lastName' | 'email' | 'whatsapp' | 'dataConsent'
  > & Partial<Pick<PersonalState, 'jobPreferences' | 'workMode' | 'availability' | 'startDate'>>;
  /**
   * Currículum que hay en este dispositivo, solo si el estado local
   * es de esta misma cuenta. La cuenta no guarda el contenido de los
   * documentos que no caben (solo el nombre): al sincronizar, ese
   * nombre sin contenido sustituía al documento recién elegido y el
   * informe se generaba sin CV.
   */
  localCvFile?: PersonalState['cvFile'];
}

const CONTACT_FIELDS = ['firstName', 'lastName', 'email', 'whatsapp'] as const;

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** contactKey derivado de los campos de contacto; '' si no hay contacto. */
function derivedContactKey(personal: Record<string, unknown>): string {
  const email = asString(personal['email']);
  const whatsapp = asString(personal['whatsapp']);
  if (!email.trim() && !whatsapp.trim()) return asString(personal['contactKey']);
  return contactKeyFor(email, whatsapp);
}

/**
 * EV-32: canales de contacto de un snapshot. Los snapshots legacy
 * pueden guardar el contacto solo en `contactKey` (sin rellenar
 * email/whatsapp): ignorarlo clasificaba como ajeno un snapshot
 * propio heredado y disparaba una falsa recuperación tras el
 * borrado.
 */
export function snapshotContacts(personal: Record<string, unknown>): AccountContacts {
  const email = asString(personal['email']);
  const whatsapp = asString(personal['whatsapp']);
  if (email.trim() || whatsapp.trim()) return { email, whatsapp };
  const key = asString(personal['contactKey']);
  if (key.startsWith('email:')) return { email: key.slice('email:'.length), whatsapp: '' };
  if (key.startsWith('whatsapp:')) return { email: '', whatsapp: key.slice('whatsapp:'.length) };
  return { email: '', whatsapp: '' };
}

/**
 * EV-32: ¿el snapshot trae identidad de alguien (nombre o
 * contacto)? Un snapshot sin identidad —el estado reiniciado tras
 * un borrado, o un fantasma con juegos pero sin persona— no es de
 * nadie: es un inicio limpio, nunca una recuperación. El registro
 * exige contacto antes de cualquier actividad, así que juegos sin
 * identidad no pueden ser progreso real de la cuenta.
 */
export function snapshotHasIdentity(personal: Record<string, unknown>): boolean {
  const contacts = snapshotContacts(personal);
  return Boolean(
    asString(personal['firstName']).trim() ||
    asString(personal['lastName']).trim() ||
    contacts.email.trim() ||
    contacts.whatsapp.trim(),
  );
}

export type SnapshotIdentity = 'own' | 'legacy-own' | 'foreign' | 'unverified';

/**
 * EV-27/EV-34: ¿el snapshot del servidor pertenece a la cuenta del
 * token? Solo se hidrata con identidad probada:
 *
 * - `own`: su contacto coincide con un canal de la cuenta sin
 *   contradecir ninguno y su sessionId es el id de la cuenta.
 * - `legacy-own`: su contacto coincide con la cuenta pero su
 *   sessionId es heredado (temporal, ausente o de una sesión
 *   anterior de la misma persona; caso B de la E2E).
 * - `foreign`: su contacto contradice el de la cuenta, o trae
 *   datos de alguien sin ningún canal que coincida con la cuenta.
 *   El sessionId sellado no prueba nada por sí solo: un snapshot
 *   con campos de A y sessionId de C es de A (fallo 7.4 de la E2E
 *   2026-12-21). Nunca se sella ni se hidrata.
 * - `unverified`: aún no se conocen los canales de la cuenta y el
 *   snapshot trae datos: no se hidrata hasta poder probarlo.
 */
export function assessSnapshotIdentity(
  personal: Record<string, unknown>,
  accountId?: string,
  accountContactKey?: string,
  accountContacts?: AccountContacts,
): SnapshotIdentity {
  if (!accountId) return 'own';
  const snapSessionId = asString(personal['sessionId']);
  // EV-34: un snapshot sin identidad de nadie es inicio limpio
  // (quien hidrata lo resuelve antes de llegar aquí), salvo que
  // su sessionId sea de otra cuenta. Con identidad, hace falta
  // prueba de contacto.
  if (!snapshotHasIdentity(personal)) {
    return snapSessionId.startsWith('acc_') && snapSessionId !== accountId ? 'foreign' : 'legacy-own';
  }
  // EV-30/EV-34: con los canales de la cuenta conocidos, manda la
  // coincidencia canal a canal. Contradecir un canal es ajeno
  // aunque el sessionId venga sellado con el id de la cuenta; no
  // coincidir en ningún canal también es ajeno, porque el sello
  // no convierte campos de otra persona en propios.
  if (accountContacts && (accountContacts.email || accountContacts.whatsapp)) {
    // EV-32: los canales del snapshot incluyen el contactKey
    // heredado cuando email/whatsapp vienen vacíos.
    const snapContacts = snapshotContacts(personal);
    if (contactsContradict(snapContacts, accountContacts)) return 'foreign';
    if (contactsMatch(snapContacts, accountContacts)) {
      return snapSessionId === accountId ? 'own' : 'legacy-own';
    }
    return 'foreign';
  }
  const snapContactKey = derivedContactKey(personal);
  if (snapContactKey && accountContactKey) {
    if (snapContactKey !== accountContactKey) return 'foreign';
    return snapSessionId === accountId ? 'own' : 'legacy-own';
  }
  // EV-34: sin canales conocidos no hay prueba posible. Un
  // sessionId de otra cuenta es ajeno; cualquier otro snapshot
  // con datos queda sin verificar y no se hidrata hasta conocer
  // los canales de la cuenta.
  if (snapSessionId.startsWith('acc_') && snapSessionId !== accountId) return 'foreign';
  return 'unverified';
}

/**
 * El currículum que queda tras sincronizar. Manda el de la cuenta,
 * salvo cuando solo trae el nombre y este dispositivo tiene el
 * contenido de ese mismo documento: entonces se conserva el local.
 */
export function mergeCvFile(
  serverCv: PersonalState['cvFile'],
  localCv: PersonalState['cvFile'],
): PersonalState['cvFile'] {
  if (!serverCv || typeof serverCv.fileName !== 'string') return null;
  if (!serverCv.fileContent && localCv?.fileContent && localCv.fileName === serverCv.fileName) {
    return localCv;
  }
  return serverCv;
}

export interface HydrateResult {
  status: 'hydrated' | 'foreign' | 'empty' | 'unverified';
}

export function hydrateFromServer(
  dispatch: AppDispatch,
  data: ServerProgress,
  options: HydrateOptions = {},
): HydrateResult {
  if (!data.progress) return { status: 'empty' };
  const personal = { ...((data.progress.personal ?? {}) as Record<string, unknown>) };
  const { accountId, accountContactKey, accountContacts, localPersonal } = options;

  if (accountId) {
    // EV-32: un snapshot sin identidad no es de nadie: inicio
    // limpio, nunca recuperación, aunque su sessionId sea de otra
    // cuenta. Solo si el estado local propio puede rellenarlo
    // (paso 1 recién guardado) se continúa con la hidratación.
    if (!snapshotHasIdentity(personal)) {
      // EV-34: rellenar un snapshot vacío solo con estado local
      // probado propio (sessionId exacto y contacto coincidente
      // con la cuenta). Sin canales conocidos no hay prueba y el
      // inicio limpio lo resuelve el coordinador subiendo el
      // estado local, nunca hidratando sin verificar.
      const localContacts0: AccountContacts = {
        email: localPersonal?.email ?? '',
        whatsapp: localPersonal?.whatsapp ?? '',
      };
      const localKey0 = localPersonal
        ? derivedContactKey(localPersonal as unknown as Record<string, unknown>)
        : '';
      const hasContacts0 = Boolean(accountContacts && (accountContacts.email || accountContacts.whatsapp));
      const matches0 = hasContacts0
        ? contactsMatch(localContacts0, accountContacts as AccountContacts) &&
          !contactsContradict(localContacts0, accountContacts as AccountContacts)
        : Boolean(localKey0 && accountContactKey && localKey0 === accountContactKey);
      const localCanFill = Boolean(localPersonal) && matches0 &&
        Boolean(localPersonal?.firstName?.trim() || localPersonal?.email?.trim() || localPersonal?.whatsapp?.trim());
      if (!localCanFill) return { status: 'empty' };
    }

    // EV-27/EV-34: el sello de identidad solo se aplica con
    // identidad probada. Un snapshot ajeno no se hidrata: quien
    // sincroniza reinicia el estado local y registra el
    // incidente. Uno sin verificar (canales aún desconocidos)
    // tampoco se hidrata: la sincronización queda pendiente
    // hasta conocer los canales de la cuenta.
    const identity = assessSnapshotIdentity(personal, accountId, accountContactKey, accountContacts);
    if (identity === 'foreign') return { status: 'foreign' };
    if (identity === 'unverified') return { status: 'unverified' };

    // EV-25: un snapshot legacy de la misma cuenta puede traer un
    // sessionId que no es el id de la cuenta (p. ej. de una sesión
    // temporal anterior). La identidad manda el token: sin esta
    // normalización, prerrelleno, guardas y la guarda de subida
    // tratan a la propia cuenta como una sesión ajena.
    //
    // Y si la persona acaba de guardar su contacto en el paso 1 y
    // el snapshot del servidor aún no lo trae (subida pendiente o
    // snapshot viejo), lo recién guardado de esta misma cuenta no
    // se pierde bajo la hidratación: solo se rellenan huecos.
    // EV-27/EV-34: el relleno exige identidad local probada de
    // esta cuenta: sessionId exacto y contacto coincidente con
    // la cuenta. El sessionId sellado sobre campos de otra
    // persona no prueba nada. Y cada campo rellenado debe ser
    // coherente por sí mismo: un canal local que la cuenta no
    // tiene (o que contradice el suyo) no entra en el snapshot.
    const localContactKey = localPersonal
      ? derivedContactKey(localPersonal as unknown as Record<string, unknown>)
      : '';
    // EV-30: coincidencia canal a canal cuando se conocen los
    // canales de la cuenta (una cuenta dual no rechaza su propio
    // estado enviado por un solo canal).
    const localContacts: AccountContacts = {
      email: localPersonal?.email ?? '',
      whatsapp: localPersonal?.whatsapp ?? '',
    };
    const hasAccountContacts = Boolean(accountContacts && (accountContacts.email || accountContacts.whatsapp));
    const contactMatches = hasAccountContacts
      ? contactsMatch(localContacts, accountContacts as AccountContacts) &&
        !contactsContradict(localContacts, accountContacts as AccountContacts)
      : Boolean(localContactKey && accountContactKey && localContactKey === accountContactKey);
    // La coincidencia de contacto prueba la identidad local
    // (incluido el estado adoptable EV-30 con sessionId legacy);
    // el sessionId exacto sin coincidencia no prueba nada.
    const localIsOwn = Boolean(localPersonal) && contactMatches;
    if (localIsOwn && localPersonal) {
      const fieldProven = (field: (typeof CONTACT_FIELDS)[number], value: string): boolean => {
        if (field === 'firstName' || field === 'lastName') return true;
        if (!hasAccountContacts) return true;
        const accountValue = field === 'email'
          ? (accountContacts as AccountContacts).email
          : (accountContacts as AccountContacts).whatsapp;
        if (!accountValue) return false;
        return field === 'email'
          ? normalizeContacts(value, '').email === normalizeContacts(accountValue, '').email
          : normalizeContacts('', value).whatsapp === normalizeContacts('', accountValue).whatsapp;
      };
      for (const field of CONTACT_FIELDS) {
        const serverValue = personal[field];
        const localValue = localPersonal[field];
        if ((typeof serverValue !== 'string' || serverValue.trim() === '') && localValue?.trim() && fieldProven(field, localValue)) {
          personal[field] = localValue;
        }
      }
      if (personal['dataConsent'] !== true && localPersonal.dataConsent === true) {
        personal['dataConsent'] = true;
      }
      // Feedback 2026-12-22: «el tipo de trabajo no se guarda».
      // El paso 2 guardaba solo en local y la subida iba con
      // debounce de 2 s: si la hidratación traía el snapshot del
      // paso 1 (sin preferencias) antes de esa subida, el servidor
      // pisaba el tipo de trabajo recién escrito y al volver el
      // campo estaba vacío. Como con el contacto, las
      // preferencias propias rellenan huecos del snapshot; nunca
      // sustituyen unas preferencias que el servidor ya trae.
      const localPrefs = localPersonal.jobPreferences;
      if (!hasJobPreferences(personal['jobPreferences']) && hasJobPreferences(localPrefs)) {
        personal['jobPreferences'] = localPrefs;
        // Modalidad, disponibilidad e incorporación viajan con el
        // tipo de trabajo del mismo envío del paso 2.
        if (localPersonal.workMode) personal['workMode'] = localPersonal.workMode;
        if (localPersonal.availability) personal['availability'] = localPersonal.availability;
        if (localPersonal.startDate) personal['startDate'] = localPersonal.startDate;
      }
    }
    // EV-32: tras el relleno, un snapshot que sigue sin identidad
    // (estado reiniciado tras un borrado o fantasma sin persona)
    // es un inicio limpio: no se hidrata ni dispara recuperación.
    // La recuperación EV-28 queda solo para snapshots con datos
    // de otra persona (detectados arriba como ajenos).
    if (!snapshotHasIdentity(personal)) return { status: 'empty' };
    personal['sessionId'] = accountId;
    const email = typeof personal['email'] === 'string' ? personal['email'] : '';
    const whatsapp = typeof personal['whatsapp'] === 'string' ? personal['whatsapp'] : '';
    if (email.trim() || whatsapp.trim()) {
      personal['contactKey'] = contactKeyFor(email, whatsapp);
    }
  }

  dispatch(hydratePersonalState({
    ...personal,
    cvFile: mergeCvFile(data.cv?.cvFile ?? null, options.localCvFile ?? null),
    cvAnalysis: (data.cv?.cvAnalysis as never) ?? undefined,
    report: (data.report as never) ?? undefined,
  } as never));
  if (data.progress.game) {
    dispatch(hydrateGameState(data.progress.game as never));
  }
  dispatch(hydrateProgressState({ completedGames: data.progress.completedGames ?? [] }));
  return { status: 'hydrated' };
}

// ---------------------------------------------------------------------------
// Concurrencia optimista: qué cambió aquí y cómo se funde con la cuenta
// ---------------------------------------------------------------------------

/** Partes de la evaluación que cambiaron aquí desde la última sincronización. */
export interface LocalChanges {
  profile: boolean;
  preferences: boolean;
  cv: boolean;
  report: boolean;
  games: boolean;
}

const PROFILE_FIELDS = ['firstName', 'lastName', 'email', 'whatsapp', 'dataConsent'] as const;
const PREFERENCE_FIELDS = [
  'jobPreferences', 'workMode', 'availability', 'startDate',
  'willingToRelocate', 'hasDisabilityCert', 'gdprConsent',
] as const;

/** JSON con las claves ordenadas: el mismo dato da siempre el mismo texto. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(item).sort()) sorted[key] = (item as Record<string, unknown>)[key];
    return sorted;
  }) ?? 'null';
}

/** Huella corta de un texto (longitud y dos sumas de 32 bits). */
function fingerprint(text: string): string {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = (Math.imul(b, 33) ^ code) | 0;
  }
  return `${text.length.toString(36)}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

function pick(source: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) out[field] = source[field] ?? null;
  return out;
}

/**
 * Huella de cada parte de la evaluación. Se guarda la de lo último
 * sincronizado y se compara con la del estado actual para saber qué
 * cambió aquí, sin fiarse de ningún reloj. La actividad abierta
 * (`currentGameId`) y la identidad (`sessionId`, `contactKey`) no
 * entran: abrir una actividad no es un cambio que defender.
 */
export function sectionDigests(snapshot: ProgressSnapshot): SectionDigests {
  const personal = snapshot.progress.personal;
  const game = snapshot.progress.game;
  return {
    profile: fingerprint(stableJson(pick(personal, PROFILE_FIELDS))),
    preferences: fingerprint(stableJson(pick(personal, PREFERENCE_FIELDS))),
    cv: fingerprint(stableJson({
      cvFile: snapshot.cv.cvFile ?? null,
      cvAnalysis: snapshot.cv.cvAnalysis ?? null,
      cvSkipped: personal['cvSkipped'] === true,
    })),
    report: fingerprint(stableJson(snapshot.report ?? null)),
    games: fingerprint(stableJson({
      completed: game.completedGames ?? [],
      logs: game.gameLogs ?? {},
      skills: game.softSkills ?? [],
      personalSkills: personal['softSkills'] ?? [],
      legacy: snapshot.progress.completedGames ?? [],
    })),
  };
}

/**
 * Qué partes cambiaron aquí respecto a lo último sincronizado. Sin
 * base conocida no se puede saber: cuenta como cambio lo que aquí
 * tiene contenido, para no vaciarlo con una cuenta que no lo trae.
 */
export function localChangesSince(snapshot: ProgressSnapshot, base: SectionDigests | null): LocalChanges {
  if (!base) {
    const personal = snapshot.progress.personal;
    const game = snapshot.progress.game;
    return {
      profile: PROFILE_FIELDS.some((field) => field !== 'dataConsent' && asString(personal[field]).trim() !== ''),
      preferences: hasJobPreferences(personal['jobPreferences']),
      cv: Boolean(snapshot.cv.cvFile) || personal['cvSkipped'] === true,
      report: snapshot.report != null,
      games: (game.completedGames?.length ?? 0) > 0 || Object.keys(game.gameLogs ?? {}).length > 0,
    };
  }
  const now = sectionDigests(snapshot);
  return {
    profile: now.profile !== base.profile,
    preferences: now.preferences !== base.preferences,
    cv: now.cv !== base.cv,
    report: now.report !== base.report,
    games: now.games !== base.games,
  };
}

export function hasLocalChanges(changes: LocalChanges): boolean {
  return changes.profile || changes.preferences || changes.cv || changes.report || changes.games;
}

/** El currículum tal como viaja en el PUT, para comparar con el de la cuenta. */
export function serializeCv(cv: ServerProgress['cv'] | ProgressSnapshot['cv'] | undefined): string {
  return stableJson({ cvFile: cv?.cvFile ?? null, cvAnalysis: cv?.cvAnalysis ?? null });
}

interface GameSide {
  completed: string[];
  logs: Record<string, GameLog[]>;
  skills: Map<string, SoftSkill>;
  personalSkills: Map<string, unknown>;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function gameSide(game: unknown, personal: Record<string, unknown>): GameSide {
  const g = game && typeof game === 'object' ? (game as Record<string, unknown>) : {};
  const softSkills = (Array.isArray(g['softSkills']) ? g['softSkills'] : [])
    .filter((skill): skill is SoftSkill => Boolean(skill) && typeof skill === 'object');
  const rawLogs = g['gameLogs'] && typeof g['gameLogs'] === 'object' && !Array.isArray(g['gameLogs'])
    ? (g['gameLogs'] as Record<string, GameLog[]>)
    : {};
  const skills = new Map<string, SoftSkill>();
  for (const skill of softSkills) {
    const id = skill.id || skill.gameId;
    if (typeof id === 'string' && id) skills.set(id, skill);
  }
  const personalSkills = new Map<string, unknown>();
  for (const entry of Array.isArray(personal['softSkills']) ? personal['softSkills'] : []) {
    const name = entry && typeof entry === 'object' ? (entry as { skill?: unknown }).skill : undefined;
    if (typeof name === 'string' && name) personalSkills.set(name, entry);
  }
  return {
    completed: stringList(g['completedGames']),
    // Con la copia que guarda cada competencia donde falten respuestas.
    logs: restoreGameLogs({ gameLogs: rawLogs, softSkills }),
    skills,
    personalSkills,
  };
}

function logsOf(side: GameSide, gameId: string): GameLog[] {
  const logs = side.logs[gameId];
  return Array.isArray(logs) ? logs : [];
}

/** Momento de la última respuesta de una actividad (0 si no se sabe). */
function lastAnswerTime(logs: GameLog[]): number {
  let latest = 0;
  for (const log of logs) {
    const raw: unknown = log?.timestamp;
    const time = raw instanceof Date ? raw.getTime() : Date.parse(typeof raw === 'string' ? raw : '');
    if (!Number.isNaN(time) && time > latest) latest = time;
  }
  return latest;
}

/**
 * Funde lo que hay en este dispositivo con lo que guarda la cuenta
 * cuando ambos han avanzado por separado (otra pestaña u otro
 * dispositivo guardó entretanto). Función pura.
 *
 * - Actividades, una a una: gana la que está terminada; si ninguna o
 *   las dos lo están, la que tiene más respuestas; a igualdad, la de
 *   respuesta más reciente y, si tampoco decide, la de la cuenta.
 * - Datos personales, preferencias, currículum e informe: gana lo de
 *   aquí solo si cambió aquí desde la última sincronización; si no,
 *   lo de la cuenta. Un informe de la cuenta deja de valer si aquí
 *   cambiaron el currículum o las respuestas con las que se hizo.
 * - La actividad abierta es de cada dispositivo: se conserva la de aquí.
 */
export function mergeProgress(
  local: ProgressSnapshot,
  server: ServerProgress,
  changed: LocalChanges,
): ProgressSnapshot {
  if (!server.progress) return local;
  const localPersonal = local.progress.personal;
  const serverPersonal = (server.progress.personal ?? {}) as Record<string, unknown>;
  const mine = gameSide(local.progress.game, localPersonal);
  const theirs = gameSide(server.progress.game, serverPersonal);

  const ids: string[] = [];
  const addIds = (list: Iterable<string>) => {
    for (const id of list) if (!ids.includes(id)) ids.push(id);
  };
  addIds(theirs.completed);
  addIds(mine.completed);
  addIds(Object.keys(theirs.logs));
  addIds(Object.keys(mine.logs));
  addIds(theirs.skills.keys());
  addIds(mine.skills.keys());

  const completedGames: string[] = [];
  const gameLogs: Record<string, GameLog[]> = {};
  const softSkills: SoftSkill[] = [];
  // Las competencias sin actividad que decida: las de la cuenta y,
  // encima, las de aquí.
  const personalSkills = new Map<string, unknown>([...theirs.personalSkills, ...mine.personalSkills]);
  let localAnswersWon = false;

  for (const id of ids) {
    const mineDone = mine.completed.includes(id);
    const theirsDone = theirs.completed.includes(id);
    const mineLogs = logsOf(mine, id);
    const theirsLogs = logsOf(theirs, id);
    let localWins: boolean;
    if (mineDone !== theirsDone) localWins = mineDone;
    else if (mineLogs.length !== theirsLogs.length) localWins = mineLogs.length > theirsLogs.length;
    else localWins = lastAnswerTime(mineLogs) > lastAnswerTime(theirsLogs);
    const winner = localWins ? mine : theirs;
    const loser = localWins ? theirs : mine;
    if (localWins && (mineDone !== theirsDone || stableJson(mineLogs) !== stableJson(theirsLogs))) {
      localAnswersWon = true;
    }
    const done = winner.completed.includes(id);
    if (done) completedGames.push(id);
    const logs = logsOf(winner, id);
    if (logs.length > 0) gameLogs[id] = logs;
    const skill = winner.skills.get(id);
    if (skill) softSkills.push(skill);
    // El resultado de la competencia acompaña a la actividad que gana.
    const skillName = skill?.name ?? loser.skills.get(id)?.name;
    if (typeof skillName === 'string' && skillName) {
      const result = winner.personalSkills.get(skillName);
      if (result) personalSkills.set(skillName, result);
      else if (!done) personalSkills.delete(skillName);
    }
  }

  const personal: Record<string, unknown> = { ...localPersonal };
  const takeFromServer = (fields: readonly string[]) => {
    for (const field of fields) {
      if (field in serverPersonal) personal[field] = serverPersonal[field];
    }
  };
  // Una cuenta sin nombre ni contacto no puede vaciar los de aquí.
  if (!changed.profile && snapshotHasIdentity(serverPersonal)) takeFromServer(PROFILE_FIELDS);
  // Como al hidratar: unas preferencias de aquí rellenan el hueco de
  // la cuenta, nunca al revés.
  if (!changed.preferences && (hasJobPreferences(serverPersonal['jobPreferences']) ||
      !hasJobPreferences(localPersonal['jobPreferences']))) {
    takeFromServer(PREFERENCE_FIELDS);
  }
  if (!changed.cv) personal['cvSkipped'] = serverPersonal['cvSkipped'] === true;
  personal['softSkills'] = [...personalSkills.values()];
  const email = asString(personal['email']);
  const whatsapp = asString(personal['whatsapp']);
  if (email.trim() || whatsapp.trim()) personal['contactKey'] = contactKeyFor(email, whatsapp);
  personal['completed'] = computeRegistrationCompleted({
    firstName: asString(personal['firstName']),
    lastName: asString(personal['lastName']),
    jobPreferences: personal['jobPreferences'] as PersonalState['jobPreferences'],
  });

  const cv: ProgressSnapshot['cv'] = changed.cv
    ? local.cv
    : {
      cvFile: mergeCvFile(server.cv?.cvFile ?? null, local.cv.cvFile),
      cvAnalysis: server.cv?.cvAnalysis ?? null,
    };

  let report: unknown;
  if (changed.report) report = local.report ?? null;
  else if (changed.cv || localAnswersWon) report = null;
  else report = server.report ?? null;

  const game: GameState = {
    currentGameId: local.progress.game.currentGameId ?? null,
    completedGames,
    gameLogs,
    softSkills,
  };
  const legacyCompleted = stringList(server.progress.completedGames);
  for (const id of stringList(local.progress.completedGames)) {
    if (!legacyCompleted.includes(id)) legacyCompleted.push(id);
  }
  return {
    progress: { personal, game, completedGames: legacyCompleted },
    cv,
    report: report as ProgressSnapshot['report'],
  };
}

/** Aplica al estado local un snapshot ya fundido (identidad ya probada). */
export function applySnapshot(dispatch: AppDispatch, snapshot: ProgressSnapshot): void {
  dispatch(hydratePersonalState({
    ...snapshot.progress.personal,
    cvFile: snapshot.cv.cvFile ?? null,
    cvAnalysis: (snapshot.cv.cvAnalysis as never) ?? undefined,
    report: (snapshot.report as never) ?? undefined,
  } as never));
  dispatch(hydrateGameState(snapshot.progress.game));
  dispatch(hydrateProgressState({ completedGames: snapshot.progress.completedGames }));
}
