/**
 * EV-15: sincronización del progreso con la cuenta.
 *
 * El servidor guarda {progress, cv, report} por cuenta. Al acceder,
 * el servidor manda si tiene datos; los cambios locales se guardan
 * con PUT /api/progress (debounce en AuthContext).
 */
import type { AppDispatch, RootState } from '../app/store';
import { hydratePersonalState } from '../features/personal/personalSlice';
import type { PersonalState } from '../features/personal/personalSlice';
import { hydrateGameState } from '../features/games/gameSlice';
import { hydrateProgressState } from '../features/progress/progressSlice';
import { contactKeyFor } from './session';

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
  /** Estado personal local previo a la hidratación. */
  localPersonal?: Pick<
    PersonalState,
    'sessionId' | 'contactKey' | 'firstName' | 'lastName' | 'email' | 'whatsapp' | 'dataConsent'
  >;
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

export type SnapshotIdentity = 'own' | 'legacy-own' | 'foreign';

/**
 * EV-27: ¿el snapshot del servidor pertenece a la cuenta del token?
 *
 * - `own`: su sessionId es el id de la cuenta.
 * - `legacy-own`: snapshot de la misma cuenta con identidad heredada
 *   (sessionId de una sesión temporal o ausente): se normaliza solo
 *   si nada contradice que es de esta cuenta — en particular, si su
 *   contacto coincide con el de /api/auth/me (caso B de la E2E:
 *   sessionId ajeno pero contactKey propio).
 * - `foreign`: snapshot de otra cuenta (sessionId de otra cuenta o
 *   contacto distinto del de la cuenta). Nunca se sella: sellarlo
 *   lo volvería indistinguible del propio y se cementaría al
 *   re-subirse (agujero EV-25 diagnosticado el 2026-12-21).
 */
export function assessSnapshotIdentity(
  personal: Record<string, unknown>,
  accountId?: string,
  accountContactKey?: string,
): SnapshotIdentity {
  if (!accountId) return 'own';
  const snapSessionId = asString(personal['sessionId']);
  if (snapSessionId === accountId) return 'own';
  const snapContactKey = derivedContactKey(personal);
  if (snapContactKey && accountContactKey) {
    return snapContactKey === accountContactKey ? 'legacy-own' : 'foreign';
  }
  // Sin contacto comparable: un sessionId de otra cuenta es ajeno;
  // uno temporal (usr_, ses-, uuid) o ausente es legacy de esta cuenta.
  if (snapSessionId.startsWith('acc_')) return 'foreign';
  return 'legacy-own';
}

export interface HydrateResult {
  status: 'hydrated' | 'foreign' | 'empty';
}

export function hydrateFromServer(
  dispatch: AppDispatch,
  data: ServerProgress,
  options: HydrateOptions = {},
): HydrateResult {
  if (!data.progress) return { status: 'empty' };
  const personal = { ...((data.progress.personal ?? {}) as Record<string, unknown>) };
  const { accountId, accountContactKey, localPersonal } = options;

  if (accountId) {
    // EV-27: el sello de identidad solo se aplica con coherencia.
    // Un snapshot ajeno no se hidrata: quien sincroniza reinicia el
    // estado local y registra el incidente, porque un snapshot del
    // servidor nunca debería pertenecer a otra cuenta.
    if (assessSnapshotIdentity(personal, accountId, accountContactKey) === 'foreign') {
      return { status: 'foreign' };
    }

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
    // EV-27: el relleno exige identidad local de esta cuenta —
    // sessionId propio o contactKey coincidente con /api/auth/me.
    // EV-29: el sessionId propio no basta si el contacto local
    // contradice el de la cuenta: un sessionId sellado sobre
    // campos de otra persona no debe rellenar huecos con ellos.
    const localContactKey = localPersonal
      ? derivedContactKey(localPersonal as unknown as Record<string, unknown>)
      : '';
    const contactCoherent = !accountContactKey || !localContactKey ||
      localContactKey === accountContactKey;
    const localIsOwn = Boolean(localPersonal) && contactCoherent && (
      localPersonal?.sessionId === accountId ||
      Boolean(localContactKey && accountContactKey && localContactKey === accountContactKey)
    );
    if (localIsOwn && localPersonal) {
      for (const field of CONTACT_FIELDS) {
        const serverValue = personal[field];
        const localValue = localPersonal[field];
        if ((typeof serverValue !== 'string' || serverValue.trim() === '') && localValue?.trim()) {
          personal[field] = localValue;
        }
      }
      if (personal['dataConsent'] !== true && localPersonal.dataConsent === true) {
        personal['dataConsent'] = true;
      }
    }
    personal['sessionId'] = accountId;
    const email = typeof personal['email'] === 'string' ? personal['email'] : '';
    const whatsapp = typeof personal['whatsapp'] === 'string' ? personal['whatsapp'] : '';
    if (email.trim() || whatsapp.trim()) {
      personal['contactKey'] = contactKeyFor(email, whatsapp);
    }
  }

  dispatch(hydratePersonalState({
    ...personal,
    cvFile: data.cv?.cvFile ?? null,
    cvAnalysis: (data.cv?.cvAnalysis as never) ?? undefined,
    report: (data.report as never) ?? undefined,
  } as never));
  if (data.progress.game) {
    dispatch(hydrateGameState(data.progress.game as never));
  }
  dispatch(hydrateProgressState({ completedGames: data.progress.completedGames ?? [] }));
  return { status: 'hydrated' };
}
