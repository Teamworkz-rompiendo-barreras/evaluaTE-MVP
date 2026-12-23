/**
 * EV-15: sincronización del progreso con la cuenta.
 *
 * El servidor guarda {progress, cv, report} por cuenta. Al acceder,
 * el servidor manda si tiene datos; los cambios locales se guardan
 * con PUT /api/progress (debounce en AuthContext).
 */
import type { AppDispatch, RootState } from '../app/store';
import { hasJobPreferences, hydratePersonalState } from '../features/personal/personalSlice';
import type { PersonalState } from '../features/personal/personalSlice';
import { hydrateGameState } from '../features/games/gameSlice';
import { hydrateProgressState } from '../features/progress/progressSlice';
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
