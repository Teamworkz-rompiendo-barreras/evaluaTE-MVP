/* eslint-disable no-console */
/* eslint-disable @typescript-eslint/no-explicit-any */
// src/pages/ResultadosPage.tsx

import React, { useEffect, useState, useRef, useMemo } from 'react';
import { useAppSelector } from '../app/hooks';
import type { RootState } from '../app/store';
import logo from '../assets/Logo_teamworkz.png';
import '../styles/print.css';
import '../styles/report.css';
import '../styles/stars.css';
import { filterValidSoftSkills } from '../utils/data-validation';
import useCvRating from '../hooks/useCvRating';
import { games } from '../data/games';
import { answersForCompletedGames, levelForScore, scoreGame } from '../utils/gameScoring';
import { useAuth } from '../context/AuthContext';
import { API_CONFIG } from '../config/api';
import { GAME_NAME_MAP } from '../config/gameNames';
import { contactsContradict, contactsMatch, getStoredToken, getTokenInfo } from '../utils/session';
import DeleteDeviceDataButton from '../components/DeleteDeviceDataButton';
import { usePageTitle } from '../hooks/usePageTitle';
import { bandForSkill, isEvidenceSkill, evidenceText, evidenceDefinition, evidenceSummary, atsBand, cleanReportText, stripEvidenceScores, hasBiasedPhrase, normalizeSkillName } from '../utils/evidenceBands';

interface AdvancedReport {
  // EV-10: 'ia' si el texto se redactó con modelo de IA, 'reglas' si no
  metodo_generacion?: string;
  datos_personales: Record<string, string>;
  resumen_ejecutivo: string;
  // Campo interno de compatibilidad: nunca se muestra (sin índice global).
  puntuacion_global?: number;
  resumen_evidencia?: string;
  interpretacion_global: string;
  perfil_competencias: Array<{ categoria: string, competencias: Array<{nombre: string, puntuacion: number, nivel: string, explicacion: string}> }>;
  fortalezas_principales: Array<{nombre: string, explicacion_practica: string}>;
  areas_mejora: Array<{nombre: string, porque_afecta: string, como_mejorar: string, acciones_concretas: string[]}>;
  analisis_cv: {
    resumen: string;
    experiencia: string[];
    formacion: string[];
    idiomas: string[];
    software: string[];
    valoraciones: {formato: number, claridad: number, coherencia: number, info_clave: number, ortografia: number};
    puntos_fuertes: string[];
    aspectos_mejorar: string[];
    ats_compatibilidad: number;
    ats_banda?: string;
    ats_explicacion: string;
  };
  entornos_ideales: string[];
  roles_recomendados: Array<{titulo: string, nivel: string, modalidad: string, por_que_encaja: string, demanda_laboral: string}>;
  plan_accion: {dias_30: string[], dias_60: string[], dias_90: string[]};
  estrategia_busqueda: string[];
  herramientas_recomendadas: Array<{nombre: string, para_que_sirve: string}>;
  resultados_juegos: Array<{juego: string, que_mide: string, resultado: string, interpretacion: string, aplicacion_entrevista: string}>;
  recomendaciones_personalizadas: string[];
  recursos_adicionales: Array<{nombre: string, tipo: string, descripcion: string}>;
  mensaje_final: string;
}

type CvStars = 1 | 2 | 3 | 4 | 5;

const safeArray = (arr: any): any[] => Array.isArray(arr) ? arr : [];

const formatText = (text: any) => {
  if (text === null || text === undefined || text === '') return null;
  
  let safeText = '';
  if (typeof text === 'string') {
    safeText = text;
  } else if (typeof text === 'object') {
    const values = Object.values(text);
    safeText = values.filter(v => typeof v === 'string').join(': ') || JSON.stringify(text);
  } else {
    safeText = String(text);
  }

  const parts = safeText.split(/(\*\*.*?\*\*)/g);
  return (
    <span className="inline">
      {parts.map((part, index) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          const cleanText = part.replace(/\*\*/g, '');
          return <strong key={index} className="font-bold text-inherit">{cleanText}</strong>;
        }
        return <React.Fragment key={index}>{part}</React.Fragment>;
      })}
    </span>
  );
};

const StarsGold: React.FC<{ n: any }> = ({ n }) => {
  const num = typeof n === 'number' ? n : Number(n);
  const safeN = isNaN(num) ? 3 : Math.max(1, Math.min(5, Math.round(num)));
  const filled = "★".repeat(safeN);
  const empty = "★".repeat(5 - safeN);
  return (
    <span role="img" aria-label={`${safeN} de 5 estrellas`} className="inline-flex tracking-widest">
      <span className="text-[#5137E4] font-bold text-lg" aria-hidden="true">{filled}</span>
      <span className="text-slate-400 font-bold text-lg" aria-hidden="true">{empty}</span>
    </span>
  );
};

const formatGameName = (value: any) => {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  if (GAME_NAME_MAP[raw]) return GAME_NAME_MAP[raw];

  const normalized = raw
    .replace(/[_-]+/g, ' ')
    .trim();

  if (!normalized) return raw;
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
};

export default function ResultadosPage() {
  usePageTitle('Tu informe · EvaluaTE');
  const { loading: authLoading, account, identityVerified } = useAuth();
  const personal = useAppSelector((state: RootState) => state.personal);
  const game = useAppSelector((state: RootState) => state.game);
  // EV-34: el informe nunca se acepta desde el estado de
  // navegación (history state sin ligar a la cuenta): se genera
  // con la sesión verificada o se recupera de la cuenta.
  const [reportData, setReportData] = useState<AdvancedReport | null>(null);
  const [reportAccountId, setReportAccountId] = useState<string | null>(null);
  // EV-34: generar, exportar o valorar el informe exige que el
  // estado local sea probado de la cuenta de la sesión y que el
  // informe pertenezca a esa misma cuenta.
  const tokenInfo = getTokenInfo(getStoredToken());
  const identityOk = !tokenInfo?.isAccount || Boolean(
    identityVerified && account && tokenInfo.sub === account.id &&
    personal.sessionId === account.id &&
    contactsMatch(
      { email: personal.email ?? '', whatsapp: personal.whatsapp ?? '' },
      { email: account.email ?? '', whatsapp: account.whatsapp ?? '' },
    ) &&
    !contactsContradict(
      { email: personal.email ?? '', whatsapp: personal.whatsapp ?? '' },
      { email: account.email ?? '', whatsapp: account.whatsapp ?? '' },
    ),
  );
  const freshSessionToken = (): string | null => {
    const tok = getStoredToken();
    const info = getTokenInfo(tok);
    if (!tok || !info || info.expired) return null;
    if (info.isAccount && (!identityOk || (reportAccountId && reportAccountId !== info.sub))) return null;
    return tok;
  };
  const [loadingIa, setLoadingIa] = useState<boolean>(false);
  const [loadingMessage, setLoadingMessage] = useState<string>('Preparando tu informe…');

  // Las 10 competencias se muestran solo con banda de evidencia
  // (sólida/funcional/inicial): describen tus respuestas en las
  // actividades, no son baremos poblacionales ni una nota global.
  const bandFor = bandForSkill;
  const [errorIa, setErrorIa] = useState<string>('');
  
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [pdfExportError, setPdfExportError] = useState<string>('');
  const [pdfGenerationMessage, setPdfGenerationMessage] = useState<string>('Preparando el documento...');
  const [exportEta, setExportEta] = useState<number | null>(null);
  const [exportProgress, setExportProgress] = useState<number>(0);
  const exportIntervalRef = useRef<number | null>(null);
  
  const [retryCount, setRetryCount] = useState<number>(0);
  
  const reportRef = useRef<HTMLDivElement>(null);
  const isFetchingRef = useRef(false) as React.MutableRefObject<boolean>;
  
  const [feedback, setFeedback] = useState<{ rating: string, comment: string }>({ rating: '', comment: '' });
  const [feedbackSent, setFeedbackSent] = useState(false);
  const [feedbackError, setFeedbackError] = useState('');
  
  const { rateCv: submitRating } = useCvRating(personal?.report?.userId ?? '', (personal?.report as any)?.id ?? '');

  const asStars = (n: number): CvStars => (n < 1 ? 1 : n > 5 ? 5 : Math.round(n)) as CvStars;

  const softSkillsData = useMemo(() => {
    const allCombinedSkillsMap = new Map();
    [...safeArray(personal?.softSkills), ...safeArray(game?.softSkills)].forEach(rawSkill => {
      const s = rawSkill as any;
      const skillName = s?.skill || s?.name || s?.softSkill;
      if (s && skillName) {
        const key = String(skillName).toLowerCase().trim();
        if (!allCombinedSkillsMap.has(key) || (Number(s.score) || 0) > (Number(allCombinedSkillsMap.get(key)?.score) || 0)) {
          allCombinedSkillsMap.set(key, { ...s, skill: skillName });
        }
      }
    });
    // Las actividades terminadas con respuestas guardadas se puntúan
    // desde esas respuestas: es el dato que se ve y el que el
    // servidor recalcula. Lo guardado solo se usa si faltan las
    // respuestas (estados antiguos).
    for (const g of games) {
      if (!safeArray(game?.completedGames).includes(g.id)) continue;
      const result = scoreGame(g, game?.gameLogs?.[g.id]);
      if (result.answered === 0) continue;
      const key = g.softSkill.toLowerCase().trim();
      allCombinedSkillsMap.set(key, {
        ...(allCombinedSkillsMap.get(key) ?? {}),
        skill: g.softSkill,
        score: result.score,
        level: levelForScore(result.score),
        confidence: result.score,
      });
    }
    return filterValidSoftSkills(Array.from(allCombinedSkillsMap.values()));
  }, [personal?.softSkills, game?.softSkills, game?.completedGames, game?.gameLogs]);

  useEffect(() => {
    if (isExportingPdf) {
      const estimated = 15; // initial ETA in seconds
      setExportEta(estimated);
      setExportProgress(5);
      // increment progress and decrement ETA
      exportIntervalRef.current = window.setInterval(() => {
        setExportEta(prev => (prev === null ? null : Math.max(0, prev - 1)));
        setExportProgress(prev => Math.min(95, Math.round(prev + Math.random() * 8 + 3)));
      }, 1000) as unknown as number;
    } else {
      if (exportIntervalRef.current) {
        clearInterval(exportIntervalRef.current);
        exportIntervalRef.current = null;
      }
      if (exportProgress > 0) setExportProgress(100);
      setTimeout(() => {
        setExportEta(null);
        setExportProgress(0);
      }, 800);
    }
    return () => {
      if (exportIntervalRef.current) {
        clearInterval(exportIntervalRef.current);
        exportIntervalRef.current = null;
      }
    };
  }, [isExportingPdf]);

  const candidateName = useMemo(() => {
    if (personal?.firstName) {
      return `${personal.firstName} ${personal.lastName || ''}`.trim();
    }
    return reportData?.datos_personales?.['Nombre'] || reportData?.datos_personales?.['nombre'] || 'Candidato';
  }, [personal, reportData]);

  const displayPersonalData = useMemo(() => {
    // EV-01: la identidad mostrada es la del registro de esta sesión.
    // El contacto extraído del CV nunca sustituye al canal registrado.
    const result: Record<string, string> = { 'NOMBRE COMPLETO': candidateName };
    if (personal?.email) result['EMAIL'] = personal.email;
    if (personal?.whatsapp) result['WHATSAPP'] = personal.whatsapp;

    if (!reportData?.datos_personales || typeof reportData.datos_personales !== 'object' || Array.isArray(reportData.datos_personales)) {
        return result;
    }

    const identityKeys = new Set(['nombre', 'email', 'telefono', 'teléfono', 'whatsapp']);
    Object.entries(reportData.datos_personales).forEach(([key, value]) => {
      if (!identityKeys.has(key.toLowerCase())) {
        result[key.toUpperCase()] = String(value || '-');
      }
    });
    return result;
  }, [reportData, candidateName, personal]);

  useEffect(() => {
    // EV-34: la valoración solo se expone si el informe local
    // pertenece a la cuenta de la sesión.
    const reportUserId = personal?.report?.userId ?? '';
    if (!identityOk || (tokenInfo?.isAccount && reportUserId !== tokenInfo.sub)) return;
    (window as any).__rateCv = (v: number) => submitRating(asStars(v));
    return () => { try { delete (window as any).__rateCv; } catch { /* no-op */ } };
  }, [submitRating, identityOk, personal?.report?.userId, tokenInfo?.isAccount, tokenInfo?.sub]);

  useEffect(() => {
    if (reportData) return;
    if (authLoading || !personal || !game || !identityOk) return;
    
    const fetchIaReport = async () => {
      if (isFetchingRef.current) return;
      isFetchingRef.current = true;
      setLoadingIa(true);
      setErrorIa('');
      
      try {
        const envBaseUrl = API_CONFIG.BASE_URL ?? 'http://localhost:8080';
        const baseUrl = envBaseUrl.replace(/\/$/, '');

        // EV-15: el informe se genera con la sesión de cuenta. Sin
        // sesión no se inventa una de invitado: se pide acceder.
        const token = freshSessionToken();
        if (!token) {
          throw new Error('Tu sesión ha caducado. Accede con tu código desde «Ya tengo cuenta» para generar tu informe.');
        }
        const analyzeAccountId = getTokenInfo(token)?.sub ?? null;

        setLoadingMessage('Generando tu informe a partir de tus respuestas y tu CV…');
        const formData = new FormData();
        formData.append("game_results", JSON.stringify({
          completedGames: game.completedGames,
          softSkills: softSkillsData,
          // Con las respuestas, el servidor recalcula la puntuación.
          answers: answersForCompletedGames(games, game.completedGames, game.gameLogs),
        }));
        
        const rawPrefs = personal.jobPreferences;
        const safePreferences: Record<string, any> = (typeof rawPrefs === 'object' && rawPrefs !== null && !Array.isArray(rawPrefs)) 
            ? (rawPrefs as Record<string, any>) : {};

        const jobTarget =
            safePreferences['desired_roles'] ??
            safePreferences['desiredRoles'] ??
            safePreferences['role'] ??
            safePreferences['target_role'] ??
            (Array.isArray(safePreferences['areas']) ? safePreferences['areas'][0] : undefined) ??
            (typeof rawPrefs === 'string' ? rawPrefs : undefined) ??
            personal.jobPreferences;

        const normalizedRoleList = Array.isArray(jobTarget)
            ? jobTarget.filter(Boolean)
            : jobTarget ? [String(jobTarget)] : [];

        formData.append("preferences", JSON.stringify({
          ...safePreferences,
          desired_roles: normalizedRoleList,
          desiredRoles: normalizedRoleList,
          workMode: personal.workMode ?? safePreferences['workMode'] ?? safePreferences['work_mode'] ?? 'remoto',
          work_mode: personal.workMode ?? safePreferences['workMode'] ?? safePreferences['work_mode'] ?? 'remoto',
          fullName: `${personal.firstName || ''} ${personal.lastName || ''}`.trim(),
          // EV-01/EV-02: el canal del registro manda sobre el contacto del CV
          email: personal.email || '',
          whatsapp: personal.whatsapp || '',
          dataConsent: Boolean(personal.dataConsent),
          gdprConsent: Boolean(personal.gdprConsent),
        }));
        
        if (personal.cvAnalysis) formData.append("cv_analysis", JSON.stringify(personal.cvAnalysis));
        if (personal.cvFile && personal.cvFile.fileContent) {
          try {
            const fileResponse = await fetch(personal.cvFile.fileContent);
            const blob = await fileResponse.blob();
            formData.append("cv_file", blob, personal.cvFile.fileName || "curriculum.pdf");
          } catch (blobError) {
            console.error("Fallo reconstrucción física de archivo local:", blobError);
          }
        }

        const response = await fetch(`${baseUrl}/api/analyze`, {
            method: 'POST',
            body: formData,
            headers: { 'Authorization': `Bearer ${token}` },
        });

        if (response.status === 401) throw new Error('Acceso denegado: Sesión expirada.');
        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.detail || `Error de infraestructura (${response.status})`);
        }

        const resultData = await response.json();

        // EV-34: si la sesión cambió mientras se generaba el
        // informe, el resultado no se muestra bajo la nueva.
        if (getTokenInfo(getStoredToken())?.sub !== analyzeAccountId) {
            throw new Error('Tu sesión ha cambiado. Vuelve a acceder para generar tu informe.');
        }
        if (resultData.status === 'completado') {
            setReportAccountId(analyzeAccountId);
            setReportData(resultData.report as AdvancedReport);
            setLoadingIa(false);
            isFetchingRef.current = false;
        } else {
            throw new Error(resultData.error || 'El servidor no devolvió un informe válido.');
        }

      } catch (err: any) {
        setErrorIa(err.message || 'No hemos podido generar tu informe. Inténtalo de nuevo dentro de unos minutos.');
        setLoadingIa(false);
        isFetchingRef.current = false;
      }
    };
    
    fetchIaReport();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, retryCount, identityOk]);

  const handleDownloadPdf = async () => {
    if (!reportData) return;

    setIsExportingPdf(true);
    setPdfGenerationMessage('Generando PDF... Este proceso puede tardar unos segundos.');
    setPdfExportError('');
    
    const envBaseUrl = API_CONFIG.BASE_URL ?? 'http://localhost:8080';
    const baseUrl = envBaseUrl.replace(/\/$/, '');

    // EV-34: el token se lee en el momento de exportar y debe
    // ser el de la cuenta dueña del informe.
    const currentToken = freshSessionToken();
    if (!currentToken) {
        setPdfExportError("Tu sesión ha caducado. Accede con tu código para descargar tu informe.");
        setIsExportingPdf(false);
        return;
    }

    try {
      const response = await fetch(`${baseUrl}/api/export-pdf`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${currentToken}`
        },
        body: JSON.stringify({ report: reportData, candidate_name: candidateName })
      });

      if (response.status === 401) throw new Error('Sesión de exportación caducada.');
      if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.detail || 'No hemos podido preparar el PDF. Inténtalo de nuevo dentro de unos minutos.');
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Informe_Profesional_${candidateName.replace(/\s+/g, '_')}.pdf`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      
    } catch (error: any) {
      console.error("Fallo exportación PDF:", error);
      setPdfExportError(`Error de seguridad o conectividad: ${error.message || 'No se pudo generar el documento.'}`);
    } finally {
      setIsExportingPdf(false);
      setPdfGenerationMessage('Documento listo para descarga.');
    }
  };

  const handleFeedbackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedbackError('');
    const sessionToken = freshSessionToken();
    if (!sessionToken) {
        setFeedbackError('Sesión no válida para enviar feedback.');
        return;
    }
    try {
      const envBaseUrl = API_CONFIG.BASE_URL ?? 'http://localhost:8080';
      const baseUrl = envBaseUrl.replace(/\/$/, '');
      const res = await fetch(`${baseUrl}/api/informe-ia/feedback`, {
        method: 'POST',
        headers: { 
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${sessionToken}`
        },
        body: JSON.stringify({ informe: reportData?.resumen_ejecutivo || "N/A", rating: feedback.rating, comment: feedback.comment })
      });
      
      if (res.status === 401) {
          setFeedbackError('Sesión caducada.');
      } else if (res.ok) {
          setFeedbackSent(true);
      } else {
          const errorData = await res.json().catch(() => ({}));
          setFeedbackError(errorData.detail || 'No se pudo registrar la valoración.');
      }
    } catch { 
      setFeedbackError('Error de red. Servidor inactivo.'); 
    }
  };

  if (loadingIa && !reportData) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-white dark:bg-slate-900 px-4">
        <div className="animate-spin rounded-full h-12 w-12 border-t-4 border-b-4 border-[#5137E4] dark:border-blue-400"></div>
        {/* WCAG 2.2 AA (4.1.3): aria-live="polite" dinámico para lecturas asíncronas */}
        <div className="text-center mt-6" aria-live="polite" aria-atomic="true" role="status">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">{loadingMessage}</h2>
          <p className="text-base font-medium text-gray-600 dark:text-slate-300 mt-2">
            Suele tardar menos de un minuto. Mantén esta pestaña abierta hasta que tu informe esté listo.
          </p>
        </div>
      </div>
    );
  }

  if (errorIa && !reportData) {
    return (
      <div className="max-w-2xl mx-auto mt-20 bg-red-50 dark:bg-slate-800 border-l-4 border-red-500 p-6 rounded shadow-lg" role="alert" aria-live="assertive">
        <h3 className="text-lg font-bold text-red-800 dark:text-red-200 mb-2">Error de Procesamiento</h3>
        <p className="text-red-700 dark:text-slate-100 mb-4 break-words">{errorIa}</p>
        <button 
          onClick={() => { isFetchingRef.current = false; setRetryCount(prev => prev + 1); }} 
          className="bg-red-700 hover:bg-red-800 text-white font-bold py-2 px-6 rounded transition focus:ring-4 focus:ring-red-300"
        >
          Reintentar Proceso
        </button>
      </div>
    );
  }

  if (!reportData) return null;

  // Limpieza al renderizar, también para informes ya guardados o
  // redactados por IA con el formato antiguo: ninguna sección
  // muestra «NN/100» ni textos sesgados anteriores.
  const scoreBySkill = new Map<string, number>();
  safeArray(reportData.perfil_competencias).forEach((grupo: any) =>
    safeArray(grupo?.competencias).forEach((comp: any) => {
      if (comp?.nombre) scoreBySkill.set(normalizeSkillName(comp.nombre), Number(comp.puntuacion) || 0);
    }),
  );
  const scoreFor = (nombre: any): number | undefined =>
    scoreBySkill.get(normalizeSkillName(String(nombre ?? '')));
  const ct = (value: any): string => cleanReportText(String(value ?? ''));
  const ctSkill = (value: any, nombre: any): string =>
    cleanReportText(String(value ?? ''), String(nombre ?? ''), scoreFor(nombre));
  const cleanList = (items: any): string[] =>
    safeArray(items)
      .map((item: any) => stripEvidenceScores(String(item ?? '')))
      .filter((item: string) => item && !hasBiasedPhrase(item));
  const perfilScores = Array.from(scoreBySkill.values());
  const resumenEvidencia =
    ct(reportData.resumen_evidencia) || evidenceSummary(perfilScores);
  const interpretacion =
    ct(reportData.interpretacion_global) || resumenEvidencia;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-slate-900 py-8 font-sans text-gray-900 dark:text-slate-50 print:bg-white print:py-0">
      {/* Overlay modal to reassure users while PDF is being generated */}
      {isExportingPdf && (
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
        >
          <div className="bg-white dark:bg-slate-800 text-gray-900 dark:text-white rounded-lg shadow-lg p-6 max-w-xl w-full flex items-center gap-4">
            <div className="flex-shrink-0">
              <div className="animate-spin h-8 w-8 border-4 border-blue-600 border-t-transparent rounded-full" aria-hidden="true"></div>
            </div>
            <div className="flex-1">
              <p className="text-lg font-semibold">Generando tu documento PDF…</p>
              <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">{pdfGenerationMessage || 'Este proceso puede tardar unos segundos. No cierres esta ventana.'}</p>

              <div className="mt-4" aria-hidden={exportEta === null}>
                <div className="w-full bg-gray-200 dark:bg-slate-700 rounded-full h-3 overflow-hidden">
                  <div
                    className="h-3 bg-blue-600 dark:bg-blue-400 transition-all"
                    style={{ width: `${exportProgress}%` }}
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={exportProgress}
                  />
                </div>
                <div className="text-xs text-gray-600 dark:text-slate-300 mt-2">
                  {exportEta !== null ? (
                    <span>Aprox. {exportEta}s restantes</span>
                  ) : (
                    <span>Preparando descarga…</span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      <div ref={reportRef} id="reporte-analisis" className="max-w-[210mm] mx-auto bg-white dark:bg-slate-800 print:shadow-none shadow-xl border border-gray-200/60 dark:border-slate-700 overflow-hidden w-full print:border-gray-200">
        
        <header className="bg-[#5137E4] dark:bg-slate-950 text-white p-16 flex flex-col items-center justify-center text-center relative print:bg-[#5137E4] print:h-[290mm]">
          <img src={logo} alt="Teamworkz - Rompiendo Barreras" className="h-16 mb-12 brightness-0 invert" aria-hidden="true" />
          <h1 className="text-5xl font-black tracking-tight mb-6 leading-tight text-white">Informe Profesional<br/>de Empleabilidad</h1>
          <h2 className="text-md uppercase tracking-[0.4em] font-bold text-blue-200 mb-4">EvalúaTE</h2>
          <p className="text-lg text-blue-100 font-medium mb-20">Consultoría de Talento Corporativo y Estrategia Laboral</p>
          <div className="bg-white/10 dark:bg-slate-800/80 backdrop-blur-md px-12 py-6 rounded-xl border border-white/10 w-full max-w-md">
            <p className="text-sm text-white font-semibold mb-1">{new Date().toLocaleDateString('es-ES', { year: 'numeric', month: 'long', day: 'numeric' })}</p>
            <h2 className="text-3xl font-bold tracking-tight text-white">{candidateName}</h2>
          </div>
        </header>

        <div className="html2pdf__page-break"></div>

        <main className="p-12 space-y-12 print:p-10">
          <section aria-labelledby="resumen-evidencia" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <div className="flex flex-col items-center bg-gray-50 dark:bg-slate-900 rounded-xl p-8 border border-gray-200/50 dark:border-slate-600">
              <span id="resumen-evidencia" className="text-xs font-bold uppercase tracking-wider text-[#5137E4] dark:text-blue-300 block mb-4">Resumen de evidencia por competencias</span>
              <p className="text-gray-700 dark:text-slate-100 leading-relaxed font-semibold text-sm">
                {formatText(interpretacion)}
              </p>
              <p className="text-xs text-gray-600 dark:text-slate-300 mt-3 text-center">
                Cada competencia se lee por separado con su banda de evidencia
                (sólida, funcional o inicial), a partir de 5 escenas tras un ejemplo
                de práctica que no puntúa. No hay una nota global que las promedie:
                son competencias distintas. Es orientación para tu búsqueda de
                empleo, no una medición clínica ni psicométrica.
              </p>
            </div>
          </section>

          <section aria-labelledby="resumen-ejecutivo" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="resumen-ejecutivo" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-4 uppercase tracking-wider border-b border-[#5137E4]/10">1. Resumen Ejecutivo</h2>
            <p className="text-sm leading-relaxed text-gray-700 dark:text-slate-100 font-medium">
              {formatText(ct(reportData.resumen_ejecutivo) || resumenEvidencia)}
            </p>
          </section>

          <section aria-labelledby="perfil-personal" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="perfil-personal" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-4 uppercase tracking-wider border-b border-[#5137E4]/10">2. Perfil Personal</h2>
            <div className="flex flex-wrap gap-4">
              {Object.entries(displayPersonalData).map(([key, value]) => (
                <div key={key} className="flex-1 min-w-[150px] bg-gray-50/80 dark:bg-slate-900 p-3 rounded border border-gray-100 dark:border-slate-600">
                  <p className="text-xs font-bold text-gray-600 dark:text-slate-300 uppercase tracking-widest mb-0.5">{key}</p>
                  <p className="text-xs font-bold text-gray-900 dark:text-white break-words" title={String(value)}>{String(value) || '-'}</p>
                </div>
              ))}
            </div>
          </section>

          <div className="html2pdf__page-break"></div>

          <section aria-labelledby="perfil-competencias" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="perfil-competencias" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-6 uppercase tracking-wider border-b border-[#5137E4]/10">3. Perfil de Competencias</h2>
            <table className="w-full mb-8 border border-gray-200 dark:border-slate-600 rounded-xl overflow-hidden">
              <caption className="text-left text-sm font-semibold text-gray-700 dark:text-slate-200 mb-2">
                Banda de evidencia de cada competencia en las actividades
              </caption>
              <thead>
                <tr className="bg-gray-50 dark:bg-slate-900">
                  <th scope="col" className="text-left text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-slate-300 px-4 py-2">Competencia</th>
                  <th scope="col" className="text-left text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-slate-300 px-4 py-2">Banda de evidencia</th>
                </tr>
              </thead>
              <tbody>
                {safeArray(reportData.perfil_competencias).flatMap((grupo: any) =>
                  safeArray(grupo?.competencias).map((comp: any, i: number) => (
                    <tr key={`${comp.nombre}-${i}`} className="border-t border-gray-100 dark:border-slate-700">
                      <td className="text-sm font-semibold text-gray-800 dark:text-white px-4 py-2">{formatText(comp.nombre)}</td>
                      <td className="text-sm text-gray-700 dark:text-slate-100 px-4 py-2">{bandFor(comp.puntuacion || 0, comp.nombre)}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>

            <div className="flex flex-col space-y-8 mt-6 w-full">
              {safeArray(reportData.perfil_competencias).map((grupo, idx) => (
                <div key={idx} className="break-inside-avoid w-full">
                  <h3 className="text-xs font-bold text-gray-600 dark:text-slate-300 uppercase tracking-widest mb-4 border-l-4 border-[#5137E4] pl-2 bg-gray-50/50 dark:bg-slate-900 py-1.5">{formatText(grupo.categoria)}</h3>
                  <div className="flex flex-col space-y-5 w-full">
                    {safeArray(grupo.competencias).map((comp, cIdx) => (
                      <div key={cIdx} className="border-b border-gray-50 dark:border-slate-700 pb-3 last:border-0 w-full">
                        <div className="flex justify-between items-end mb-1">
                          <span className="text-sm font-bold text-gray-800 dark:text-white">{formatText(comp.nombre)}</span>
                          <span className="text-xs font-black text-[#5137E4] dark:text-slate-900 bg-blue-50 dark:bg-blue-200 px-2 py-0.5 rounded">{bandFor(comp.puntuacion || 0, comp.nombre)}</span>
                        </div>
                        <p className="text-xs text-gray-700 dark:text-slate-100 leading-relaxed">{formatText(isEvidenceSkill(comp.nombre) ? evidenceText(comp.nombre, comp.puntuacion || 0) : ct(comp.explicacion))}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <div className="html2pdf__page-break"></div>

          <section aria-labelledby="fortalezas-principales" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="fortalezas-principales" className="text-lg font-bold text-emerald-700 dark:text-emerald-300 pb-2 mb-4 uppercase tracking-wider border-b border-emerald-100 dark:border-slate-600">4. Fortalezas Principales</h2>
            <div className="flex flex-col space-y-4 w-full">
              {safeArray(reportData.fortalezas_principales).map((f, idx) => (
                <div key={idx} className="bg-emerald-50/40 dark:bg-slate-900 p-5 rounded-lg border-l-4 border-emerald-500 w-full">
                  <h3 className="text-sm font-bold text-emerald-900 dark:text-emerald-200 mb-2 uppercase tracking-wider">{formatText(f.nombre)}</h3>
                  <p className="text-xs text-emerald-800 dark:text-slate-100 leading-relaxed">{formatText(ctSkill(f.explicacion_practica, f.nombre))}</p>
                </div>
              ))}
            </div>
          </section>

          <section aria-labelledby="areas-mejora" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="areas-mejora" className="text-lg font-bold text-amber-800 dark:text-amber-300 pb-2 mb-4 uppercase tracking-wider border-b border-amber-100 dark:border-slate-600">5. Áreas de Mejora</h2>
            <div className="flex flex-col space-y-4 w-full">
              {safeArray(reportData.areas_mejora).map((m, idx) => (
                <div key={idx} className="bg-amber-50/30 dark:bg-slate-900 p-5 rounded-lg border-l-4 border-amber-500 w-full">
                  <h3 className="text-sm font-bold text-amber-900 dark:text-amber-200 mb-2 uppercase tracking-wider">{formatText(m.nombre)}</h3>
                  <p className="text-xs text-amber-800 dark:text-slate-100 mb-3">{formatText(ctSkill(m.porque_afecta, m.nombre))}</p>
                  <div className="mt-3 pt-3 border-t border-amber-200/50 dark:border-amber-700/50">
                    <p className="text-xs font-bold text-amber-900 dark:text-amber-200 uppercase tracking-widest mb-2">Apoyos y próximos pasos:</p>
                    <ul className="list-disc list-inside text-xs text-amber-800 dark:text-slate-100 space-y-1.5">
                      {cleanList(m.acciones_concretas).map((acc, aIdx) => <li key={aIdx}>{formatText(acc)}</li>)}
                    </ul>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <div className="html2pdf__page-break"></div>

          <section aria-labelledby="analisis-cv" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="analisis-cv" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-6 uppercase tracking-wider border-b border-[#5137E4]/10">6. Análisis Profesional del CV</h2>
            <div className="flex flex-col items-center gap-4 mb-8 bg-gray-50 dark:bg-slate-900 p-6 rounded-xl border border-gray-100 dark:border-slate-600 w-full">
              <div className="flex flex-col items-center justify-center w-full max-w-[320px] bg-white dark:bg-slate-800 p-4 rounded-lg border border-gray-200/60 dark:border-slate-600">
                <span className="text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wide text-center">Compatibilidad con sistemas de filtrado (ATS)</span>
                <div className="text-2xl font-black text-[#5137E4] dark:text-blue-300 my-1">{reportData.analisis_cv?.ats_banda || atsBand(reportData.analisis_cv?.ats_compatibilidad || 0)}</div>
                <p className="text-xs text-gray-600 dark:text-slate-300 mt-2 text-center">
                  Estimación de lo fácil que resulta leer tu CV para los programas automáticos que usan algunas empresas para clasificar candidaturas. Es orientativa: cada empresa usa criterios distintos.
                </p>
                {reportData.analisis_cv?.ats_explicacion && (
                  <p className="text-xs text-gray-700 dark:text-slate-200 mt-2 text-center">{formatText(ct(reportData.analisis_cv.ats_explicacion).replace(/\s+(?:del|de un|de)\s+\d+\s*%/g, '').replace(/\d+\s*%/g, ''))}</p>
                )}
              </div>
              <p className="text-sm text-gray-700 dark:text-slate-100 italic border-l-4 border-gray-400 dark:border-slate-500 pl-4 mt-2">"{formatText(ct(reportData.analisis_cv?.resumen))}"</p>
            </div>
            
            <div className="flex flex-col space-y-6 w-full">
              <div>
                <h3 className="font-bold text-gray-600 dark:text-slate-300 uppercase text-xs tracking-wider mb-3">Valoración de tu CV (de 1 a 5 estrellas)</h3>
                <p className="text-xs text-gray-600 dark:text-slate-300 mb-3">
                  Cada estrella resume una comprobación automática de tu documento (estructura, claridad, coherencia, información clave y ortografía). Sirve para saber qué mejorar primero, no es una nota oficial.
                </p>
                <ul className="space-y-2 bg-gray-50/50 dark:bg-slate-900 p-4 rounded-lg border border-gray-200 dark:border-slate-600">
                  <li className="flex justify-between items-center border-b border-gray-200 dark:border-slate-700 pb-2">
                    <span className="text-sm font-semibold text-gray-700 dark:text-slate-100">Formato Estructural</span> <StarsGold n={reportData.analisis_cv?.valoraciones?.formato} />
                  </li>
                  <li className="flex justify-between items-center border-b border-gray-200 dark:border-slate-700 pb-2">
                    <span className="text-sm font-semibold text-gray-700 dark:text-slate-100">Claridad Narrativa</span> <StarsGold n={reportData.analisis_cv?.valoraciones?.claridad} />
                  </li>
                  <li className="flex justify-between items-center border-b border-gray-200 dark:border-slate-700 pb-2">
                    <span className="text-sm font-semibold text-gray-700 dark:text-slate-100">Coherencia de Trayectoria</span> <StarsGold n={reportData.analisis_cv?.valoraciones?.coherencia} />
                  </li>
                  <li className="flex justify-between items-center border-b border-gray-200 dark:border-slate-700 pb-2">
                    <span className="text-sm font-semibold text-gray-700 dark:text-slate-100">Información de Impacto Clave</span> <StarsGold n={reportData.analisis_cv?.valoraciones?.info_clave} />
                  </li>
                  <li className="flex justify-between items-center">
                    <span className="text-sm font-semibold text-gray-700 dark:text-slate-100">Léxico y Ortografía</span> <StarsGold n={reportData.analisis_cv?.valoraciones?.ortografia} />
                  </li>
                </ul>
              </div>
              
              <div className="bg-emerald-50/40 dark:bg-slate-900 p-4 rounded-lg border border-emerald-200 dark:border-emerald-600 w-full">
                <h4 className="font-bold text-emerald-800 dark:text-emerald-300 text-xs uppercase tracking-wider mb-2">Puntos Fuertes</h4>
                <ul className="list-disc list-inside text-sm text-emerald-800 dark:text-slate-100 space-y-1">
                  {cleanList(reportData.analisis_cv?.puntos_fuertes).map((p, i) => <li key={i}>{formatText(p)}</li>)}
                </ul>
              </div>
              <div className="bg-rose-50/40 dark:bg-slate-900 p-4 rounded-lg border border-rose-200 dark:border-rose-600 w-full">
                <h4 className="font-bold text-rose-800 dark:text-rose-300 text-xs uppercase tracking-wider mb-2">Aspectos a Corregir</h4>
                <ul className="list-disc list-inside text-sm text-rose-800 dark:text-slate-100 space-y-1">
                  {cleanList(reportData.analisis_cv?.aspectos_mejorar).map((p, i) => <li key={i}>{formatText(p)}</li>)}
                </ul>
              </div>
            </div>
          </section>

          <section aria-labelledby="entornos-ideales" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="entornos-ideales" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-4 uppercase tracking-wider border-b border-[#5137E4]/20 dark:border-slate-600">7. Entornos Ideales</h2>
            <ul className="space-y-3 bg-gray-50/80 dark:bg-slate-900 p-5 rounded-lg border border-gray-200 dark:border-slate-600 w-full">
              {safeArray(reportData.entornos_ideales).map((e, idx) => (
                <li key={idx} className="flex gap-3 text-sm text-gray-800 dark:text-slate-100 leading-relaxed">
                  <span className="text-[#5137E4] dark:text-blue-300 shrink-0 mt-0.5" aria-hidden="true">▪</span> <span>{formatText(ct(e))}</span>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="roles-recomendados" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="roles-recomendados" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-4 uppercase tracking-wider border-b border-[#5137E4]/20 dark:border-slate-600">8. Roles Recomendados de Transición</h2>
            <div className="flex flex-col space-y-5 w-full">
              {safeArray(reportData.roles_recomendados).map((rol, idx) => (
                <div key={idx} className="bg-white dark:bg-slate-800 border p-5 rounded-lg border-gray-200/80 dark:border-slate-600 shadow-sm w-full">
                  <div className="flex justify-between items-center mb-2">
                    <h3 className="text-base font-bold text-gray-800 dark:text-white">{formatText(rol.titulo)}</h3>
                  </div>
                  <div className="flex gap-2 mb-3">
                    <span className="bg-blue-100 text-blue-800 text-xs font-bold px-2 py-0.5 rounded">{formatText(rol.nivel)}</span>
                    <span className="bg-purple-100 dark:bg-purple-200 text-purple-800 dark:text-slate-900 text-xs font-bold px-2 py-0.5 rounded">{formatText(rol.modalidad)}</span>
                  </div>
                  <p className="text-sm text-gray-700 dark:text-slate-100"><strong className="text-gray-900 dark:text-white">Justificación de encaje temporal:</strong> {formatText(ct(rol.por_que_encaja))}</p>
                  <p className="text-xs font-bold text-gray-600 dark:text-slate-300 uppercase tracking-wider mt-3">DEMANDA EN MERCADO: {formatText(rol.demanda_laboral)}</p>
                </div>
              ))}
            </div>
          </section>

          <div className="html2pdf__page-break"></div>

          <section aria-labelledby="plan-accion" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="plan-accion" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-6 uppercase tracking-wider border-b border-[#5137E4]/20 dark:border-slate-600">9. Plan de Acción de Capacitación</h2>
            <div className="flex flex-col space-y-6 w-full">
              <div className="bg-white dark:bg-slate-900 border rounded-lg overflow-hidden border-gray-200 dark:border-slate-600 w-full">
                <div className="bg-blue-950 dark:bg-slate-950 text-white px-5 py-3 font-bold uppercase tracking-wider text-sm border-b dark:border-slate-700">Fase 1: Primeros 30 Días</div>
                <ul className="p-5 space-y-3">
                  {safeArray(reportData.plan_accion?.dias_30).map((a, i) => (
                    <li key={i} className="flex gap-3 text-sm text-gray-800 dark:text-slate-100"><span className="text-blue-700 dark:text-blue-300 font-bold shrink-0" aria-hidden="true">✓</span> <span>{formatText(ct(a))}</span></li>
                  ))}
                </ul>
              </div>
              <div className="bg-white dark:bg-slate-900 border rounded-lg overflow-hidden border-gray-200 dark:border-slate-600 w-full">
                <div className="bg-blue-800 dark:bg-slate-950 text-white px-5 py-3 font-bold uppercase tracking-wider text-sm border-b dark:border-slate-700">Fase 2: Días 31 a 60</div>
                <ul className="p-5 space-y-3">
                  {safeArray(reportData.plan_accion?.dias_60).map((a, i) => (
                    <li key={i} className="flex gap-3 text-sm text-gray-800 dark:text-slate-100"><span className="text-blue-600 dark:text-blue-300 font-bold shrink-0" aria-hidden="true">✓</span> <span>{formatText(ct(a))}</span></li>
                  ))}
                </ul>
              </div>
              <div className="bg-white dark:bg-slate-900 border rounded-lg overflow-hidden border-gray-200 dark:border-slate-600 w-full">
                <div className="bg-blue-600 dark:bg-slate-950 text-white px-5 py-3 font-bold uppercase tracking-wider text-sm border-b dark:border-slate-700">Fase 3: Días 61 a 90</div>
                <ul className="p-5 space-y-3">
                  {safeArray(reportData.plan_accion?.dias_90).map((a, i) => (
                    <li key={i} className="flex gap-3 text-sm text-gray-800 dark:text-slate-100"><span className="text-blue-500 dark:text-blue-300 font-bold shrink-0" aria-hidden="true">✓</span> <span>{formatText(ct(a))}</span></li>
                  ))}
                </ul>
              </div>
            </div>
          </section>

          <section aria-labelledby="estrategia-busqueda" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="estrategia-busqueda" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-4 uppercase tracking-wider border-b border-[#5137E4]/20 dark:border-slate-600">10. Estrategia de Búsqueda</h2>
            <div className="flex flex-col space-y-3 w-full">
              {safeArray(reportData.estrategia_busqueda).map((est, i) => (
                <div key={i} className="text-sm text-gray-800 dark:text-slate-100 p-4 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-600 rounded-lg">
                  {formatText(ct(est))}
                </div>
              ))}
            </div>
          </section>

          <section aria-labelledby="herramientas-recomendadas" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="herramientas-recomendadas" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-4 uppercase tracking-wider border-b border-[#5137E4]/20 dark:border-slate-600">11. Herramientas Recomendadas</h2>
            <div className="flex flex-col space-y-3 w-full">
              {safeArray(reportData.herramientas_recomendadas).map((tool, i) => (
                <div key={i} className="flex flex-col bg-white dark:bg-slate-900 border p-4 rounded-lg border-gray-200 dark:border-slate-600 shadow-sm w-full">
                  <span className="text-sm font-bold text-gray-900 dark:text-white mb-1">{formatText(tool.nombre)}</span>
                  <span className="text-sm text-gray-700 dark:text-slate-100">{formatText(ct(tool.para_que_sirve))}</span>
                </div>
              ))}
            </div>
          </section>

          <div className="html2pdf__page-break"></div>

          {safeArray(reportData.resultados_juegos).length > 0 && (
            <section aria-labelledby="insights-juegos" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
              <h2 id="insights-juegos" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-4 uppercase tracking-wider border-b border-[#5137E4]/20 dark:border-slate-600">12. Detalle por actividad</h2>
              <div className="flex flex-col space-y-5 w-full">
                {safeArray(reportData.resultados_juegos).map((juego, idx) => (
                  <div key={idx} className="bg-white dark:bg-slate-900 border p-5 rounded-lg border-gray-200 dark:border-slate-600 shadow-sm relative overflow-hidden break-inside-avoid w-full">
                    <div className="absolute top-0 left-0 w-1.5 h-full bg-[#5137E4] dark:bg-blue-400"></div>
                    <h3 className="text-base font-bold text-gray-900 dark:text-white mb-1 pl-2">{formatText(formatGameName(juego.juego))}</h3>
                    <p className="text-xs font-bold text-gray-600 dark:text-slate-300 uppercase tracking-wider mb-3 pl-2">QUÉ SE OBSERVA: {formatText(evidenceDefinition(formatGameName(juego.juego)) || ct(juego.que_mide))}</p>
                    <p className="text-sm text-gray-800 dark:text-slate-100 mb-4 leading-relaxed pl-2"><strong>Qué significa:</strong> {formatText(isEvidenceSkill(formatGameName(juego.juego)) && scoreFor(formatGameName(juego.juego)) !== undefined ? `${bandFor(scoreFor(formatGameName(juego.juego)) || 0, formatGameName(juego.juego))} en las escenas de esta competencia. ${evidenceText(formatGameName(juego.juego), scoreFor(formatGameName(juego.juego)) || 0)}` : ct(juego.interpretacion))}</p>
                    <div className="bg-blue-50/50 dark:bg-slate-800 p-4 rounded text-sm text-blue-950 dark:text-slate-100 border border-blue-200/60 dark:border-slate-600 ml-2">
                      <strong className="block mb-1 text-[#5137E4] dark:text-blue-300 font-bold">Transferencia a Entrevista:</strong> <span className="block">{formatText(ctSkill(juego.aplicacion_entrevista, formatGameName(juego.juego)))}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section aria-labelledby="ajustes-inmediatos" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="ajustes-inmediatos" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-4 uppercase tracking-wider border-b border-[#5137E4]/20 dark:border-slate-600">13. Ajustes Inmediatos</h2>
            <ul className="flex flex-col space-y-3 w-full">
              {safeArray(reportData.recomendaciones_personalizadas).map((rec, i) => (
                <li key={i} className="flex gap-3 text-sm text-gray-800 dark:text-slate-100 bg-gray-50 dark:bg-slate-900 p-4 rounded border border-gray-200 dark:border-slate-600">
                  <span className="text-[#5137E4] dark:text-blue-300 font-bold shrink-0 mt-0.5" aria-hidden="true">▪</span> <span>{formatText(ct(rec))}</span>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="recursos-formativos" className="break-inside-avoid border-b pb-8 border-gray-100 dark:border-slate-600">
            <h2 id="recursos-formativos" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 pb-2 mb-4 uppercase tracking-wider border-b border-[#5137E4]/20 dark:border-slate-600">14. Recursos Formativos Recomendados</h2>
            <div className="flex flex-col space-y-4 w-full">
              {safeArray(reportData.recursos_adicionales).map((rec, i) => (
                <div key={i} className="bg-white dark:bg-slate-900 border p-5 rounded-lg border-gray-200 dark:border-slate-600 shadow-sm w-full">
                  <div className="flex justify-between items-center mb-2">
                    <span className="text-sm font-bold text-gray-900 dark:text-white">{formatText(rec.nombre)}</span>
                    <span className="text-xs font-black uppercase tracking-wider bg-blue-100 px-2 py-0.5 rounded text-[#5137E4] dark:text-blue-100 whitespace-nowrap">{formatText(rec.tipo)}</span>
                  </div>
                  <p className="text-sm text-gray-700 dark:text-slate-100 leading-relaxed">{formatText(ct(rec.descripcion))}</p>
                </div>
              ))}
            </div>
          </section>

          <section aria-labelledby="veredicto" className="break-inside-avoid bg-[#5137E4] dark:bg-slate-950 text-white p-10 rounded-xl text-center shadow border dark:border-slate-700">
            <h2 id="veredicto" className="text-xl font-bold text-blue-200 mb-4 uppercase tracking-widest">Orientación final</h2>
            <p className="text-base font-medium leading-relaxed italic max-w-3xl mx-auto dark:text-slate-100">
              "{formatText(ct(reportData.mensaje_final) || resumenEvidencia)}"
            </p>
          </section>

          {/* EV-10: transparencia sobre la generación del informe */}
          <section aria-labelledby="como-se-genero" className="break-inside-avoid border border-gray-200 dark:border-slate-600 rounded-xl p-6 bg-gray-50 dark:bg-slate-900">
            <h2 id="como-se-genero" className="text-lg font-bold text-[#5137E4] dark:text-blue-300 mb-3">Cómo se ha generado este informe</h2>
            <div className="text-sm text-gray-700 dark:text-slate-200 space-y-2">
              <p>
                Este informe se ha generado automáticamente a partir de tus respuestas en las actividades
                y de tu CV{reportData.metodo_generacion === 'ia'
                  ? ', con ayuda de un modelo de inteligencia artificial que redacta los textos a partir de esos datos'
                  : ', con reglas fijas de redacción (sin inteligencia artificial generativa)'}.
              </p>
              <p>
                Las bandas de evidencia resumen tus respuestas en cada actividad (práctica sin
                puntuar y 5 escenas). Son una orientación para tu búsqueda de empleo: no son una
                medición clínica ni psicométrica, no predicen si
                conseguirás un trabajo y ninguna empresa decide solo con este informe.
              </p>
              <p>
                Si algo no te representa, puedes repetir las actividades o escribirnos a{' '}
                <a href="mailto:hola@teamworkz.co" className="underline font-semibold">hola@teamworkz.co</a>{' '}
                para pedir revisión humana. Tu informe es tuyo: compártelo solo con quien tú decidas.
              </p>
            </div>
          </section>

        </main>
      </div>

      {!isExportingPdf && (
        <div className="no-print max-w-[210mm] mx-auto mt-6 bg-white dark:bg-slate-800 p-8 rounded-xl border border-gray-200 dark:border-slate-700 shadow">
          {!feedbackSent ? (
            <form onSubmit={handleFeedbackSubmit} className="max-w-md mx-auto">
              <fieldset className="mb-5 flex flex-col items-center gap-4 w-full">
                <legend className="text-sm font-bold text-center w-full mb-4 text-gray-700 dark:text-white uppercase tracking-widest">¿Te ha resultado útil este informe?</legend>
                <div className="flex justify-center gap-4 w-full">
                  <label className="flex items-center gap-2 cursor-pointer bg-gray-50 dark:bg-slate-900 hover:bg-gray-100 dark:hover:bg-slate-950 px-5 py-3 rounded-lg border border-gray-200 dark:border-slate-600 focus-within:ring-2 focus-within:ring-[#5137E4] transition-colors">
                    <input type="radio" name="rating" value="útil" required onChange={(e) => setFeedback({ ...feedback, rating: e.target.value })} className="w-6 h-6 min-w-6 shrink-0" />
                    <span className="text-sm font-bold text-gray-800 dark:text-slate-100">Informe de alto valor</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer bg-gray-50 dark:bg-slate-900 hover:bg-gray-100 dark:hover:bg-slate-950 px-5 py-3 rounded-lg border border-gray-200 dark:border-slate-600 focus-within:ring-2 focus-within:ring-[#5137E4] transition-colors">
                    <input type="radio" name="rating" value="no útil" required onChange={(e) => setFeedback({ ...feedback, rating: e.target.value })} className="w-6 h-6 min-w-6 shrink-0" />
                    <span className="text-sm font-bold text-gray-800 dark:text-slate-100">Necesita ajustes</span>
                  </label>
                </div>
              </fieldset>
              <label htmlFor="tus-comentarios" className="block text-sm font-semibold text-gray-700 dark:text-slate-100 mb-1">
                Tus comentarios
              </label>
              <textarea
                id="tus-comentarios"
                placeholder="Cuéntanos qué te ha ayudado o qué mejorarías (opcional)"
                className="w-full p-4 border border-gray-300 dark:border-slate-500 bg-white dark:bg-slate-900 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-slate-300 rounded-lg mb-4 text-sm focus:ring-2 focus:ring-[#5137E4] focus:outline-none transition-shadow"
                onChange={(e) => setFeedback({ ...feedback, comment: e.target.value })}
                aria-describedby={feedbackError ? 'feedback-error' : undefined}
                aria-invalid={feedbackError ? 'true' : 'false'}
              />
              <div aria-live="polite" className="w-full">
                {feedbackError && <p id="feedback-error" role="alert" className="text-sm text-red-700 dark:text-red-300 font-bold mb-3 text-center">{feedbackError}</p>}
              </div>
              <button type="submit" className="w-full bg-gray-900 hover:bg-black dark:bg-blue-600 dark:hover:bg-blue-700 text-white text-sm font-bold py-3 rounded-lg transition-colors focus:ring-2 focus:ring-offset-2 focus:ring-gray-900 min-h-[44px]">
                Enviar comentarios
              </button>
            </form>
          ) : (
            <div className="text-center text-sm text-emerald-800 dark:text-emerald-200 font-bold p-4 bg-emerald-100 dark:bg-slate-900 rounded border border-emerald-200 dark:border-emerald-700" role="status">
              Gracias: tus comentarios se han enviado correctamente.
            </div>
          )}
          
          <div className="mt-6 pt-6 border-t dark:border-slate-700 text-center">
            {pdfExportError && (
              <div role="alert" aria-live="assertive" className="mb-4 p-3 bg-red-50 dark:bg-slate-800 text-red-700 dark:text-red-300 text-sm font-bold border-l-4 border-red-500 rounded text-left">
                {pdfExportError}
              </div>
            )}

            {isExportingPdf && (
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="mb-4 flex items-center justify-center gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-semibold text-blue-800 dark:border-blue-700 dark:bg-slate-900 dark:text-blue-200"
              >
                <div className="animate-spin h-4 w-4 border-2 border-blue-700 border-t-transparent rounded-full dark:border-blue-300 dark:border-t-transparent" aria-hidden="true"></div>
                {pdfGenerationMessage}
              </div>
            )}

            <button 
              onClick={handleDownloadPdf} 
              disabled={isExportingPdf}
              aria-busy={isExportingPdf}
              aria-live="polite"
              className="bg-[#5137E4] dark:bg-blue-600 hover:bg-blue-800 dark:hover:bg-blue-700 text-white font-bold py-4 px-10 rounded-lg transition-colors text-base flex items-center justify-center mx-auto gap-3 focus:ring-4 focus:ring-blue-200 disabled:opacity-50"
            >
              {isExportingPdf ? (
                <>
                  <div className="animate-spin h-5 w-5 border-2 border-white border-t-transparent rounded-full" aria-hidden="true"></div>
                  Generando PDF...
                </>
              ) : (
                <>
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                  Descargar Informe (PDF)
                </>
              )}
            </button>
            <p className="mt-3 text-sm text-gray-700 dark:text-slate-200 max-w-md text-center">
              Si usas lector de pantalla, lee el informe en esta página: el PDF puede no estar preparado para él.
            </p>

            <div className="mt-6">
              <DeleteDeviceDataButton />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}