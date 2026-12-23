import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Download, Printer, RefreshCw } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '../app/hooks';
import { useAuth } from '../context/AuthContext';
import { games } from '../data/games';
import { saveReport } from '../features/personal/personalSlice';
import { usePageTitle } from '../hooks/usePageTitle';
import { apiErrorMessage, apiFetch } from '../utils/api';
import { filterValidSoftSkills } from '../utils/data-validation';
import { dataUrlToBlob } from '../utils/dataUrl';
import { focusOnMount } from '../utils/focus';
import { answersForCompletedGames, levelForScore, scoreGame } from '../utils/gameScoring';
import { getStoredToken, getTokenInfo, isLocalStateOfAccount } from '../utils/session';
import DeleteDeviceDataButton from '../components/DeleteDeviceDataButton';
import ReportBody from '../components/report/ReportBody';
import { asReport, toText } from '../components/report/types';

const SESSION_EXPIRED = 'Tu sesión ha caducado. Entra otra vez con tu código.';
const GENERIC_ERROR = 'No hemos podido preparar tu informe. Inténtalo de nuevo dentro de unos minutos.';
const NETWORK_ERROR =
  'No hemos podido conectar con el servidor. Revisa tu conexión a internet e inténtalo de nuevo.';
const LONG_REQUEST_MS = 70000;

type Rating = 'útil' | 'no útil';

interface ReportError {
  message: string;
  /** La sesión ha caducado: la salida es volver a entrar. */
  expired: boolean;
}

/** Error con un mensaje que ya está escrito para la persona. */
class ReportFailure extends Error {
  readonly expired: boolean;

  constructor(message: string, expired = false) {
    super(message);
    this.name = 'ReportFailure';
    this.expired = expired;
  }
}

function toReportError(error: unknown): ReportError {
  if (error instanceof ReportFailure) return { message: error.message, expired: error.expired };
  return { message: NETWORK_ERROR, expired: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export default function ResultadosPage() {
  usePageTitle('Tu informe · EvalúaTE');
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { loading: authLoading, account, identityVerified, saveStatus , noteServerVersion } = useAuth();
  const personal = useAppSelector((state) => state.personal);
  const game = useAppSelector((state) => state.game);

  // El informe guardado se pinta tal cual, sin volver a pedirlo.
  const stored = personal.report?.status === 'completado' ? personal.report : null;
  const report = useMemo(() => asReport(stored?.report), [stored]);
  const generatedAt = stored?.generatedAt ?? '';

  // EV-34: generar, exportar o valorar exige que el estado local sea,
  // probado, el de la cuenta de la sesión.
  const tokenInfo = getTokenInfo(getStoredToken());
  const identityOk =
    !tokenInfo?.isAccount ||
    Boolean(
      identityVerified &&
        account &&
        tokenInfo.sub === account.id &&
        isLocalStateOfAccount(personal, account),
    );

  const freshSessionToken = useCallback((): string | null => {
    const token = getStoredToken();
    const info = getTokenInfo(token);
    if (!token || !info || info.expired) return null;
    if (info.isAccount && !identityOk) return null;
    return token;
  }, [identityOk]);

  const candidateName = useMemo(() => {
    const fromRegistration = `${personal.firstName || ''} ${personal.lastName || ''}`.trim();
    if (fromRegistration) return fromRegistration;
    const data = report?.datos_personales;
    return toText(data?.['Nombre']) || toText(data?.['nombre']) || 'Tu nombre';
  }, [personal.firstName, personal.lastName, report]);

  // Las actividades terminadas se puntúan desde las respuestas
  // guardadas: es el dato que se ve y el que el servidor recalcula.
  const softSkillsData = useMemo(() => {
    const bySkill = new Map<string, Record<string, unknown>>();
    const savedSkills: unknown[] = [
      ...(Array.isArray(personal.softSkills) ? personal.softSkills : []),
      ...(Array.isArray(game.softSkills) ? game.softSkills : []),
    ];
    for (const raw of savedSkills) {
      if (!isRecord(raw)) continue;
      const name = raw['skill'] ?? raw['name'] ?? raw['softSkill'];
      if (typeof name !== 'string' || !name.trim()) continue;
      const key = name.toLowerCase().trim();
      const previous = bySkill.get(key);
      if (!previous || (Number(raw['score']) || 0) > (Number(previous['score']) || 0)) {
        bySkill.set(key, { ...raw, skill: name });
      }
    }
    const completed: readonly string[] = Array.isArray(game.completedGames) ? game.completedGames : [];
    for (const g of games) {
      if (!completed.includes(g.id)) continue;
      const result = scoreGame(g, game.gameLogs[g.id]);
      if (result.answered === 0) continue;
      const key = g.softSkill.toLowerCase().trim();
      bySkill.set(key, {
        ...(bySkill.get(key) ?? {}),
        skill: g.softSkill,
        score: result.score,
        level: levelForScore(result.score),
        confidence: result.score,
      });
    }
    return filterValidSoftSkills(Array.from(bySkill.values()));
  }, [personal.softSkills, game.softSkills, game.completedGames, game.gameLogs]);

  const [generating, setGenerating] = useState(false);
  const [reportError, setReportError] = useState<ReportError | null>(null);
  // Mensaje del lector de pantalla al cambiar de estado la página.
  const [announcement, setAnnouncement] = useState('');
  const inFlightRef = useRef(false);

  const generateReport = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setGenerating(true);
    setReportError(null);
    try {
      const token = freshSessionToken();
      if (!token) throw new ReportFailure(SESSION_EXPIRED, true);
      const accountId = getTokenInfo(token)?.sub ?? null;

      const formData = new FormData();
      formData.append(
        'game_results',
        JSON.stringify({
          completedGames: game.completedGames,
          softSkills: softSkillsData,
          // Con las respuestas, el servidor recalcula la puntuación.
          answers: answersForCompletedGames(games, game.completedGames, game.gameLogs),
        }),
      );

      const rawPrefs: unknown = personal.jobPreferences;
      const prefs: Record<string, unknown> = isRecord(rawPrefs) ? rawPrefs : {};
      const areas = prefs['areas'];
      const jobTarget: unknown =
        prefs['desired_roles'] ??
        prefs['desiredRoles'] ??
        prefs['role'] ??
        prefs['target_role'] ??
        (Array.isArray(areas) ? areas[0] : undefined) ??
        (typeof rawPrefs === 'string' ? rawPrefs : undefined);
      const roles: string[] = (Array.isArray(jobTarget) ? jobTarget : [jobTarget])
        .map((role) => (typeof role === 'string' ? role.trim() : ''))
        .filter((role) => role !== '');
      const workMode = personal.workMode ?? prefs['workMode'] ?? prefs['work_mode'] ?? 'remoto';
      formData.append(
        'preferences',
        JSON.stringify({
          ...prefs,
          desired_roles: roles,
          desiredRoles: roles,
          workMode,
          work_mode: workMode,
          fullName: `${personal.firstName || ''} ${personal.lastName || ''}`.trim(),
          // EV-01/EV-02: el correo del registro manda sobre el del CV.
          email: personal.email || '',
          dataConsent: Boolean(personal.dataConsent),
          gdprConsent: Boolean(personal.gdprConsent),
        }),
      );

      // El CV es opcional: sin él, el informe llega sin esa sección.
      const cvContent = personal.cvFile?.fileContent;
      if (cvContent) {
        try {
          formData.append('cv_file', dataUrlToBlob(cvContent), personal.cvFile?.fileName || 'curriculum.pdf');
        } catch {
          // CV guardado ilegible: el informe se prepara sin él.
        }
      }

      setAnnouncement('');
      const response = await apiFetch('/api/analyze', {
        method: 'POST',
        body: formData,
        token,
        timeoutMs: LONG_REQUEST_MS,
      });
      if (response.status === 401) throw new ReportFailure(SESSION_EXPIRED, true);
      if (!response.ok) throw new ReportFailure(await apiErrorMessage(response, GENERIC_ERROR));

      const result: unknown = await response.json().catch(() => null);
      // EV-34: si la sesión cambió mientras se generaba, el resultado
      // no se guarda bajo la sesión nueva.
      if (getTokenInfo(getStoredToken())?.sub !== accountId) throw new ReportFailure(SESSION_EXPIRED, true);
      const received = isRecord(result) && result['status'] === 'completado' ? asReport(result['report']) : null;
      if (!received) throw new ReportFailure(GENERIC_ERROR);

      dispatch(saveReport(received));
      // Guardar el informe sube la versión de la cuenta: se anota para
      // que el siguiente guardado no parezca un conflicto.
      if (isRecord(result) && typeof result['version'] === 'number') noteServerVersion(result['version']);
      setAnnouncement('Tu informe está listo.');
    } catch (error) {
      setReportError(toReportError(error));
    } finally {
      inFlightRef.current = false;
      setGenerating(false);
    }
  }, [dispatch, noteServerVersion, freshSessionToken, game.completedGames, game.gameLogs, personal, softSkillsData]);

  // Primera vez: se genera solo. Después solo con «Actualizar mi informe»
  // o «Intentarlo de nuevo».
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (report || authLoading || !identityOk || autoStartedRef.current) return;
    autoStartedRef.current = true;
    void generateReport();
  }, [report, authLoading, identityOk, generateReport]);

  // Al pasar de la espera al informe (o al error) cambia el `h1`: el
  // foco va al nuevo para que teclado y lector de pantalla no se pierdan.
  const view = report ? 'informe' : reportError ? 'error' : 'espera';
  const containerRef = useRef<HTMLDivElement>(null);
  const previousViewRef = useRef(view);
  useEffect(() => {
    if (previousViewRef.current === view) return;
    previousViewRef.current = view;
    containerRef.current?.querySelector<HTMLElement>('h1')?.focus();
  }, [view]);

  // El informe actual se conserva hasta que haya un documento nuevo.
  const handleAddCv = () => {
    navigate('/upload-cv', { state: { addCv: true } });
  };

  // ---- PDF ----
  const [exporting, setExporting] = useState(false);
  const [pdfStatus, setPdfStatus] = useState('');
  const [pdfError, setPdfError] = useState('');

  const handleDownloadPdf = async () => {
    if (!report || exporting) return;
    setExporting(true);
    setPdfError('');
    setPdfStatus('Preparando tu PDF. Suele tardar unos segundos.');
    try {
      const token = freshSessionToken();
      if (!token) throw new ReportFailure(SESSION_EXPIRED, true);
      const response = await apiFetch('/api/export-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ report, candidate_name: candidateName }),
        token,
        timeoutMs: LONG_REQUEST_MS,
      });
      if (response.status === 401) throw new ReportFailure(SESSION_EXPIRED, true);
      if (!response.ok) {
        throw new ReportFailure(
          await apiErrorMessage(response, 'No hemos podido preparar el PDF. Inténtalo de nuevo dentro de unos minutos.'),
        );
      }
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `Informe_EvaluaTE_${candidateName.replace(/\s+/g, '_')}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      setPdfStatus('PDF descargado.');
    } catch (error) {
      setPdfStatus('');
      setPdfError(toReportError(error).message);
    } finally {
      setExporting(false);
    }
  };

  // ---- Valoración ----
  const [rating, setRating] = useState<Rating | ''>('');
  const [comment, setComment] = useState('');
  const [feedbackSending, setFeedbackSending] = useState(false);
  const [feedbackSent, setFeedbackSent] = useState(false);
  const [feedbackError, setFeedbackError] = useState('');

  const handleFeedbackSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (feedbackSending) return;
    if (!rating) {
      setFeedbackError('Elige primero «Sí, me ha servido» o «No mucho».');
      return;
    }
    setFeedbackError('');
    setFeedbackSending(true);
    try {
      const token = freshSessionToken();
      if (!token) throw new ReportFailure(SESSION_EXPIRED, true);
      const response = await apiFetch('/api/informe-ia/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ informe: report?.resumen_ejecutivo || 'N/A', rating, comment }),
        token,
      });
      if (response.status === 401) throw new ReportFailure(SESSION_EXPIRED, true);
      if (!response.ok) {
        throw new ReportFailure(
          await apiErrorMessage(response, 'No hemos podido enviar tu opinión. Inténtalo de nuevo.'),
        );
      }
      setFeedbackSent(true);
    } catch (error) {
      setFeedbackError(toReportError(error).message);
    } finally {
      setFeedbackSending(false);
    }
  };

  const errorLinks = (
    <ul className="mt-4 flex list-none flex-col gap-1 p-0 sm:flex-row sm:flex-wrap sm:gap-4">
      <li>
        <Link to="/acceso" className="btn-link">
          Entrar con mi código
        </Link>
      </li>
      <li>
        <Link to="/games" className="btn-link">
          Volver a mis actividades
        </Link>
      </li>
    </ul>
  );

  return (
    <div ref={containerRef} className="mx-auto w-full max-w-3xl px-4 py-8">
      {/* Región viva estable: avisa del cambio de estado de la página. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>

      {!report && reportError && (
        <div className="card">
          <h1 tabIndex={-1} className="mb-4 text-teamworkz-navy">
            No hemos podido preparar tu informe
          </h1>
          <p role="alert" className="alert alert-error">
            {reportError.message}
          </p>
          <p className="mt-4 text-gray-800">Tus respuestas siguen guardadas: no tienes que repetir nada.</p>
          {!reportError.expired && (
            <button type="button" className="btn btn-primary mt-4" onClick={() => void generateReport()}>
              <RefreshCw aria-hidden="true" size={20} />
              Intentarlo de nuevo
            </button>
          )}
          {errorLinks}
        </div>
      )}

      {!report && !reportError && (
        <div className="card text-center">
          <h1 tabIndex={-1} className="mb-4 text-teamworkz-navy">
            {generating ? 'Estamos preparando tu informe' : 'Comprobando tu sesión'}
          </h1>
          <div role="status">
            <span className="spinner" aria-hidden="true" />
            <p className="mt-4 text-gray-800">
              {generating
                ? 'Suele tardar menos de un minuto. Deja esta pestaña abierta hasta que termine.'
                : 'Un momento, por favor.'}
            </p>
          </div>
        </div>
      )}

      {report && (
        <>
          {saveStatus === 'error' && (
            <p role="status" className="alert alert-warn mb-6 print:hidden">
              Tu informe está guardado en este dispositivo. Todavía no hemos podido guardarlo en tu cuenta. Lo volveremos a intentar.
            </p>
          )}

          <ReportBody
            report={report}
            candidateName={candidateName}
            email={personal.email || ''}
            generatedAt={generatedAt}
            onAddCv={handleAddCv}
          />

          <section aria-labelledby="descargar-titulo" className="card mt-6 print:hidden">
            <h2 id="descargar-titulo" className="mb-4 text-teamworkz-navy">
              Guarda tu informe
            </h2>
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleDownloadPdf()}
                disabled={exporting}
                aria-busy={exporting}
              >
                <Download aria-hidden="true" size={20} />
                Descargar mi informe en PDF
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => window.print()}>
                <Printer aria-hidden="true" size={20} />
                Imprimir
              </button>
            </div>
            <p role="status" className="mt-3 min-h-[1.7rem] font-semibold text-gray-800">
              {pdfStatus}
            </p>
            {pdfError && (
              <p role="alert" className="alert alert-error mt-1">
                {pdfError}
              </p>
            )}
            <p className="mt-2 text-sm text-gray-700">
              Si usas lector de pantalla, lee el informe en esta página: el PDF todavía no se ha probado con ninguno.
            </p>

            <div className="mt-6 border-t border-gray-200 pt-4">
              <p className="mb-1 text-sm text-gray-700">
                ¿Has cambiado tus respuestas o tu CV? Puedes volver a preparar el informe.
              </p>
              <button
                type="button"
                className="btn-link"
                onClick={() => void generateReport()}
                disabled={generating}
                aria-busy={generating}
              >
                <RefreshCw aria-hidden="true" size={18} />
                Actualizar mi informe
              </button>
              <p role="status" className="text-sm font-semibold text-gray-800">
                {generating ? 'Actualizando tu informe. Suele tardar menos de un minuto.' : ''}
              </p>
              {reportError && (
                <div role="alert" className="alert alert-error mt-2">
                  <p>{reportError.message}</p>
                  {reportError.expired && (
                    <p className="mt-2">
                      <Link to="/acceso" className="font-semibold">
                        Entrar con mi código
                      </Link>
                    </p>
                  )}
                </div>
              )}
            </div>
          </section>

          <section aria-labelledby="opinion-titulo" className="card mt-6 print:hidden">
            <h2 id="opinion-titulo" className="mb-4 text-teamworkz-navy">
              Tu opinión
            </h2>
            {feedbackSent ? (
              <p ref={focusOnMount} tabIndex={-1} role="status" className="alert alert-ok">
                Gracias. Hemos recibido tu opinión.
              </p>
            ) : (
              <form onSubmit={(event) => void handleFeedbackSubmit(event)} noValidate>
                <fieldset
                  className="m-0 mb-5 border-0 p-0"
                  aria-describedby={feedbackError ? 'opinion-error' : undefined}
                >
                  <legend className="field-label mb-3">¿Te ha servido este informe?</legend>
                  <div className="flex flex-col gap-3 sm:flex-row">
                    <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-gray-300 bg-white px-4 py-3 text-base font-semibold text-gray-900 sm:flex-1">
                      <input
                        type="radio"
                        name="rating"
                        value="útil"
                        checked={rating === 'útil'}
                        onChange={() => {
                          setRating('útil');
                          setFeedbackError('');
                        }}
                      />
                      Sí, me ha servido
                    </label>
                    <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-gray-300 bg-white px-4 py-3 text-base font-semibold text-gray-900 sm:flex-1">
                      <input
                        type="radio"
                        name="rating"
                        value="no útil"
                        checked={rating === 'no útil'}
                        onChange={() => {
                          setRating('no útil');
                          setFeedbackError('');
                        }}
                      />
                      No mucho
                    </label>
                  </div>
                </fieldset>

                <label htmlFor="opinion-comentario" className="field-label">
                  Tu comentario (opcional)
                </label>
                <textarea
                  id="opinion-comentario"
                  onFocus={(event) => event.currentTarget.scrollIntoView({ block: 'nearest' })}
                  rows={4}
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  aria-describedby="opinion-ayuda"
                />
                <p id="opinion-ayuda" className="field-help">
                  Cuéntanos qué te ha ayudado o qué cambiarías.
                </p>

                {feedbackError && (
                  <p id="opinion-error" role="alert" className="field-error mt-3">
                    {feedbackError}
                  </p>
                )}

                <button
                  type="submit"
                  className="btn btn-primary mt-4 w-full sm:w-auto"
                  disabled={feedbackSending}
                  aria-busy={feedbackSending}
                >
                  {feedbackSending ? 'Enviando…' : 'Enviar mi opinión'}
                </button>
              </form>
            )}
          </section>

          <div className="mt-8 text-center print:hidden">
            <DeleteDeviceDataButton />
          </div>
        </>
      )}
    </div>
  );
}
