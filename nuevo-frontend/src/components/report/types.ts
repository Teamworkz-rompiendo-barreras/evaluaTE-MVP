// Forma del informe que devuelve /api/analyze. Todo es opcional: el
// texto puede venir de reglas o de un modelo, y los informes guardados
// de versiones anteriores no traen todos los campos.

export interface ReportCompetencia {
  nombre?: string;
  puntuacion?: number;
  nivel?: string;
  explicacion?: string;
}

export interface ReportGrupo {
  categoria?: string;
  competencias?: ReportCompetencia[];
}

export interface ReportFortaleza {
  nombre?: string;
  explicacion_practica?: string;
}

export interface ReportMejora {
  nombre?: string;
  porque_afecta?: string;
  como_mejorar?: string;
  acciones_concretas?: string[];
}

export interface ReportCvAnalysis {
  /** El PDF no tenía texto que leer (por ejemplo, un escaneado). */
  sin_texto?: boolean;
  resumen?: string;
  valoraciones?: {
    formato?: number;
    claridad?: number;
    coherencia?: number;
    info_clave?: number;
    ortografia?: number;
  };
  experiencia?: string[];
  formacion?: string[];
  idiomas?: string[];
  software?: string[];
  puntos_fuertes?: string[];
  aspectos_mejorar?: string[];
  ats_compatibilidad?: number;
  ats_banda?: string;
  ats_explicacion?: string;
}

export interface ReportRol {
  titulo?: string;
  nivel?: string;
  modalidad?: string;
  por_que_encaja?: string;
  demanda_laboral?: string;
}

export interface ReportHerramienta {
  nombre?: string;
  para_que_sirve?: string;
}

export interface ReportRecurso {
  nombre?: string;
  tipo?: string;
  descripcion?: string;
}

export interface ReportJuego {
  juego?: string;
  que_mide?: string;
  resultado?: string;
  interpretacion?: string;
  aplicacion_entrevista?: string;
}

export interface AdvancedReport {
  /** 'ia' si el texto lo redactó un modelo; 'reglas' si no. */
  metodo_generacion?: string;
  datos_personales?: Record<string, unknown>;
  resumen_ejecutivo?: string;
  resumen_evidencia?: string;
  interpretacion_global?: string;
  perfil_competencias?: ReportGrupo[];
  fortalezas_principales?: ReportFortaleza[];
  areas_mejora?: ReportMejora[];
  /** null cuando la persona siguió sin currículum. */
  analisis_cv?: ReportCvAnalysis | null;
  entornos_ideales?: string[];
  roles_recomendados?: ReportRol[];
  plan_accion?: { dias_30?: string[]; dias_60?: string[]; dias_90?: string[] };
  estrategia_busqueda?: string[];
  herramientas_recomendadas?: ReportHerramienta[];
  resultados_juegos?: ReportJuego[];
  en_pocas_palabras?: Array<{ titulo?: string; frases?: string[] }>;
  recomendaciones_personalizadas?: string[];
  recursos_adicionales?: ReportRecurso[];
  mensaje_final?: string;
}

/** El informe guardado llega como `unknown`: solo se acepta un objeto. */
export function asReport(value: unknown): AdvancedReport | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as AdvancedReport;
}

/** Lista segura: lo que no sea una lista cuenta como vacía. */
export function list<T>(value: readonly T[] | null | undefined): T[] {
  return Array.isArray(value) ? [...value] : [];
}

/** Texto seguro para mostrar: nunca «undefined» ni «[object Object]». */
export function toText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>)
      .filter((v): v is string => typeof v === 'string')
      .join(': ')
      .trim();
  }
  return '';
}

export function toNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}
