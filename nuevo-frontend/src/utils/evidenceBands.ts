// Bandas de evidencia del informe (las 10 competencias).
//
// Cada competencia se puntúa por evidencia: práctica sin puntuar +
// 5 situaciones, 0-2 por escena, máximo 10 (internamente score =
// evidence * 50, es decir 0-100 solo como contrato de datos). En el
// informe se presenta SOLO con su banda (sólida 8-10, funcional 5-7,
// inicial 0-4) y un texto de estrategias observadas y ajustes útiles:
// nunca con un número sobre 100, que fingiría una precisión que
// 5 situaciones no tienen. No hay índice global que promedie competencias
// distintas (propuesta aprobada por Ester el 2026-12-22); el resumen
// del conjunto cuenta bandas, no promedia. La compatibilidad ATS del
// CV también se muestra en banda, sin porcentaje.

export type EvidenceBand = 'Evidencia sólida' | 'Evidencia funcional' | 'Evidencia inicial';

/** Clave normalizada (minúsculas, sin acentos) de cada competencia. */
const SKILL_KEYS: Record<string, string> = {
  'toma de decisiones': 'decision',
  'pensamiento analitico': 'analitico',
  creatividad: 'creatividad',
  'influencia social': 'influencia',
  'curiosidad y aprendizaje': 'curiosidad',
  'resiliencia y flexibilidad': 'resiliencia',
  autoconciencia: 'autoconciencia',
  empatia: 'empatia',
  'pensamiento critico': 'critico',
  liderazgo: 'liderazgo',
};

export function normalizeSkillName(skillName?: string): string {
  return (skillName ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+sobresaliente$/, '');
}

/** Clave de competencia conocida o null (p. ej. una habilidad ajena). */
export function evidenceKeyFor(skillName?: string): string | null {
  return SKILL_KEYS[normalizeSkillName(skillName)] ?? null;
}

export function isEvidenceSkill(skillName?: string): boolean {
  return evidenceKeyFor(skillName) !== null;
}

/** Banda de evidencia desde el score interno 0-100 (evidencia 0-10 × 10). */
export function bandForSkill(score: number, _skillName?: string): EvidenceBand {
  return score >= 80
    ? 'Evidencia sólida'
    : score >= 50
      ? 'Evidencia funcional'
      : 'Evidencia inicial';
}

/** Qué mide cada competencia, en lenguaje laboral adulto. */
export const EVIDENCE_DEFINITIONS: Record<string, string> = {
  decision:
    'Elegir una acción entre alternativas teniendo en cuenta plazo, consecuencias e información disponible, comunicar la elección a quien afecta y revisarla si aparece información nueva.',
  analitico:
    'Separar un problema en partes, comparar datos con un criterio explícito, detectar discrepancias y reconocer la información que falta.',
  creatividad:
    'Generar o adaptar una alternativa útil cuando la forma habitual no funciona o puede mejorarse, respetando tiempo, coste, seguridad y accesibilidad.',
  influencia:
    'Presentar una propuesta comprensible, tener en cuenta la necesidad u objeción de la otra persona y acordar un siguiente paso, en persona, por escrito o con una prueba pequeña.',
  curiosidad:
    'Identificar algo que no se sabe, buscar información o practicar de forma accesible y aplicar o registrar lo aprendido.',
  resiliencia:
    'Recuperar una vía de trabajo viable tras un cambio, un error o más carga: pedir la información que falta, ordenar, avisar y renegociar prioridades.',
  autoconciencia:
    'Reconocer el propio estado, capacidad o preferencia y anticipar su efecto en el trabajo: identificar una señal o límite, elegir un ajuste y comunicar lo necesario por un canal viable.',
  empatia:
    'Comprensión y apoyo a otras personas en el trabajo: preguntar qué necesitan, ofrecer ayuda concreta o espacio, y reparar un problema sin culpar.',
  critico:
    'Evaluar una afirmación o decisión según la calidad de la evidencia, los criterios relevantes y el coste de equivocarse, decidiendo en proporción a la incertidumbre.',
  liderazgo:
    'Coordinar un grupo pequeño hacia un objetivo compartido claro y viable: definir el resultado, repartir responsabilidades, hacer seguimiento y abordar bloqueos o conflictos.',
};

export function evidenceDefinition(skillName: string): string {
  const key = evidenceKeyFor(skillName);
  return (key && EVIDENCE_DEFINITIONS[key]) || '';
}

const EVIDENCE_TEXT: Record<string, Record<EvidenceBand, string>> = {
  decision: {
    'Evidencia sólida':
      'En las situaciones se observan estrategias claras para decidir con plazo y consecuencias a la vista: ordenar por fecha de entrega, proteger el envío urgente, negociar una hora concreta y comunicar el cambio de prioridad por escrito. Ayuda mantener esos canales en el puesto: plazos explícitos, autoridad clara para decidir lo reversible y confirmación escrita de los cambios.',
    'Evidencia funcional':
      'En las situaciones aparecen estrategias útiles para decidir, aunque no siempre se comprueba el plazo o se comunica la elección a quien afecta. Ayudan una lista de prioridades visible, plazos por escrito y acordar qué decisiones se pueden tomar sin esperar validación.',
    'Evidencia inicial':
      'En las situaciones se observan pocas estrategias todavía para elegir entre alternativas con plazo y consecuencias. No describe a la persona: describe estas respuestas. Ayudan prioridades explícitas por escrito, ejemplos de decisiones frecuentes ya resueltas y una persona de referencia para confirmar el orden cuando dos plazos compiten.',
  },
  analitico: {
    'Evidencia sólida':
      'En las situaciones se observan estrategias claras de análisis: comparar datos con la regla esperada, agrupar por el criterio que pide la decisión, detectar una instrucción ambigua y no afirmar una causa con un solo dato. Esas estrategias sirven en inventario, control de calidad y revisión de procesos.',
    'Evidencia funcional':
      'En las situaciones aparecen estrategias de análisis útiles, aunque a veces falta relacionar los datos entre sí o confirmar el criterio antes de aplicar. Ayudan ejemplos completados, el criterio de agrupación por escrito y tiempo para recontar o verificar antes de informar.',
    'Evidencia inicial':
      'En las situaciones se observan pocas estrategias todavía para descomponer un problema y comparar datos. No describe a la persona: describe estas respuestas. Ayudan plantillas con el criterio ya definido, un ejemplo resuelto del mismo tipo de tarea y poder pedir aclaración por escrito sin penalización.',
  },
  creatividad: {
    'Evidencia sólida':
      'En las situaciones se observan estrategias claras para generar alternativas útiles dentro de las restricciones: adaptar el material disponible, proponer por escrito con un ejemplo para probar y comprobar la mejora con una medida. La novedad se combina con viabilidad, coste y accesibilidad.',
    'Evidencia funcional':
      'En las situaciones aparecen alternativas útiles, aunque no siempre se comprueban o se ajustan a todas las restricciones de la situación. Ayudan poder proponer por escrito o en un tablero asíncrono, conocer el presupuesto y el margen de prueba antes de generar opciones.',
    'Evidencia inicial':
      'En las situaciones se observan pocas estrategias todavía para buscar una alternativa cuando la forma habitual no funciona. No describe a la persona: describe estas respuestas. Ayudan ejemplos de adaptaciones ya usadas en el equipo, pruebas pequeñas reversibles y dejar claro qué restricciones son fijas y cuáles se pueden mover.',
  },
  influencia: {
    'Evidencia sólida':
      'En las situaciones se observan estrategias claras para proponer y acordar: responder a la objeción con datos, ofrecer una prueba limitada, explicar un cambio por escrito con ejemplo y pedir ayuda con tiempo, plazo y salida. Esas estrategias funcionan también sin hablar en público.',
    'Evidencia funcional':
      'En las situaciones aparecen propuestas comprensibles, aunque no siempre se recoge la objeción de la otra persona o se cierra un siguiente paso concreto. Ayudan canales escritos, pruebas pequeñas con criterio de revisión y acordar de antemano cómo se resuelven los desacuerdos de reparto.',
    'Evidencia inicial':
      'En las situaciones se observan pocas estrategias todavía para presentar una propuesta y acordar un siguiente paso. No describe a la persona: describe estas respuestas. Ayudan guiones breves para peticiones frecuentes, poder proponer por escrito y una persona de referencia cuando un desacuerdo no se cierra entre las partes.',
  },
  curiosidad: {
    'Evidencia sólida':
      'En las situaciones se observan estrategias claras de aprendizaje en el puesto: elegir formación según la tarea real, practicar en un entorno seguro anotando dudas, preguntar por el canal que funciona y probar mejoras en pequeño registrando el resultado.',
    'Evidencia funcional':
      'En las situaciones aparecen estrategias de aprendizaje útiles, aunque a veces falta la práctica segura o registrar lo aprendido para aplicarlo después. Ayudan manuales en texto, vídeos subtitulados, pedidos o casos de prueba y tiempo protegido para formarse dentro del horario.',
    'Evidencia inicial':
      'En las situaciones se observan pocas estrategias todavía para buscar información o practicar algo nuevo en el puesto. No describe a la persona: describe estas respuestas. Ayudan una ruta de aprendizaje escrita paso a paso, práctica sin riesgo antes de la tarea real y poder preguntar dudas concretas por correo o chat.',
  },
  resiliencia: {
    'Evidencia sólida':
      'En las situaciones se observan estrategias claras para recuperar una vía de trabajo viable tras un cambio, un error o más carga: pedir la información que falta, ordenar por plazo, avisar y renegociar prioridades. Ayuda mantener esos canales disponibles en el puesto: cambios avisados por escrito, prioridades explícitas y margen para reorganizar la tarea.',
    'Evidencia funcional':
      'En las situaciones aparecen estrategias útiles ante cambios, errores o más carga, aunque no en todas las situaciones: a veces se actúa sin pedir la información que falta o sin avisar. Ayudan los cambios avisados por escrito, una prioridad explícita cuando todo urge y poder renegociar la carga antes de saturarse.',
    'Evidencia inicial':
      'En las situaciones se observan pocas estrategias todavía para retomar el trabajo tras un cambio, un error o más carga. No describe a la persona: describe estas respuestas. Ayudan instrucciones por escrito, cambios avisados con margen, una lista de prioridades y una persona de referencia para consultar sin interrumpir.',
  },
  autoconciencia: {
    'Evidencia sólida':
      'En las situaciones se observan estrategias claras de gestión del propio trabajo: detectar el atasco o la sobrecarga pronto, poner un límite con criterio de cambio, comunicar lo necesario por el canal viable y usar las preferencias que ayudan a concentrarse.',
    'Evidencia funcional':
      'En las situaciones aparecen estrategias útiles para reconocer límites y preferencias, aunque no siempre se ajusta la carga o se comunica a tiempo. Ayudan pausas breves aceptadas avisando por chat, poder responder por escrito y acordar cómo pedir ayuda específica sin interrumpir.',
    'Evidencia inicial':
      'En las situaciones se observan pocas estrategias todavía para anticipar el efecto del propio estado o carga en el trabajo. No describe a la persona: describe estas respuestas. Ayudan señales acordadas de sobrecarga, un plan breve «si pasa esto, hago esto otro» y ajustes del entorno (auriculares, sala tranquila, bloques de trabajo) disponibles sin tener que justificarlos cada vez.',
  },
  empatia: {
    'Evidencia sólida':
      'En las situaciones se observan estrategias claras de comprensión y apoyo en el trabajo: preguntar qué necesita la otra persona, ofrecer ayuda concreta o espacio, y reparar un problema sin culpar. Esas estrategias funcionan en atención a clientes y en equipo, también por canales escritos.',
    'Evidencia funcional':
      'En las situaciones aparecen estrategias de apoyo útiles, aunque no siempre se comprueba qué necesita la otra persona antes de actuar. Ayuda poder preguntar directamente (también por escrito) y ofrecer opciones concretas de ayuda o de espacio.',
    'Evidencia inicial':
      'En las situaciones se observan pocas estrategias todavía para apoyar a otra persona en el trabajo. No describe a la persona: describe estas respuestas. Ayudan guiones breves para situaciones frecuentes, poder responder por escrito y tiempo para preparar la respuesta.',
  },
  critico: {
    'Evidencia sólida':
      'En las situaciones se observan estrategias claras de evaluación de evidencia: comparar fuentes y método, pedir los datos originales, probar una afirmación en pequeño y no actuar sobre un rumor sin aviso oficial. El esfuerzo de comprobación se ajusta al coste de equivocarse.',
    'Evidencia funcional':
      'En las situaciones aparecen comprobaciones útiles, aunque a veces se decide con un solo criterio o sin contrastar la fuente. Ayudan criterios de decisión escritos (precio, plazo, calidad), acceso a los datos originales y tiempo para una prueba pequeña antes de cambios grandes.',
    'Evidencia inicial':
      'En las situaciones se observan pocas estrategias todavía para distinguir hechos, interpretaciones y predicciones antes de actuar. No describe a la persona: describe estas respuestas. Ayudan una lista breve de comprobación (fuente, fecha, dato que falta), ejemplos de afirmaciones sin apoyo y acordar qué decisiones exigen segunda fuente.',
  },
  liderazgo: {
    'Evidencia sólida':
      'En las situaciones se observan estrategias claras de coordinación: convertir una preocupación en datos de viabilidad, repartir por experiencia confirmando la entrega, poner reglas escritas ante un conflicto y decidir con criterio comunicado cuando el plazo aprieta.',
    'Evidencia funcional':
      'En las situaciones aparecen estrategias de coordinación útiles, aunque no siempre se define el resultado, se hace seguimiento o se cierran los bloqueos. Ayudan objetivos y repartos por escrito, una revisión intermedia acordada y un canal visible para avisar de bloqueos.',
    'Evidencia inicial':
      'En las situaciones se observan pocas estrategias todavía para coordinar un grupo pequeño hacia un objetivo. No describe a la persona: describe estas respuestas. Ayudan una plantilla de coordinación (objetivo, reparto, revisión, bloqueos), grupos pequeños al empezar y respaldo de la persona responsable en las decisiones con plazo corto.',
  },
};

/** Texto nuevo del informe para una competencia (solo banda, sin /100). */
export function evidenceText(skillName: string, score: number): string {
  const key = evidenceKeyFor(skillName);
  if (!key) return '';
  return EVIDENCE_TEXT[key]?.[bandForSkill(score, skillName)] ?? '';
}

/**
 * Resumen del conjunto sin índice global: cuenta competencias por
 * banda en vez de promediar competencias distintas.
 */
export function evidenceSummary(scores: number[]): string {
  if (!scores.length) return '';
  const counts: Record<EvidenceBand, number> = {
    'Evidencia sólida': 0,
    'Evidencia funcional': 0,
    'Evidencia inicial': 0,
  };
  for (const score of scores) counts[bandForSkill(score)] += 1;
  const parts = (Object.keys(counts) as EvidenceBand[])
    .filter((band) => counts[band] > 0)
    .map(
      (band) =>
        `${band.toLowerCase()} en ${counts[band]} ${counts[band] === 1 ? 'competencia' : 'competencias'}`,
    );
  return `En el conjunto de actividades se observa ${parts.join(', ')}. Cada competencia se lee por separado: no se promedian entre sí ni se resumen en una sola nota.`;
}

/** Compatibilidad ATS del CV en banda, sin porcentaje. */
export function atsBand(score: number): string {
  return score >= 75
    ? 'Compatibilidad alta'
    : score >= 50
      ? 'Compatibilidad funcional'
      : 'Compatibilidad a reforzar';
}

// Frases de los textos antiguos con sesgo (pre-reescritura) que no
// deben reaparecer al renderizar informes ya guardados o redactados
// por IA con el formato anterior.
const BIASED_PHRASES = [
  'señales no verbales',
  'necesidades implícitas',
  'parálisis por análisis',
  'resistencia pasiva',
  'puntos ciegos',
  'brecha más urgente',
  'motivo real de descarte',
  'nivel de empleabilidad alto',
  'nivel de empleabilidad medio',
  'puntuación global',
  'nota global',
  'índice global',
  'indice global',
  'subiendo esa puntuación',
];

export function hasBiasedPhrase(text: string): boolean {
  const lower = (text ?? '').toLowerCase();
  return BIASED_PHRASES.some((phrase) => lower.includes(phrase));
}

/**
 * Quita cualquier «NN/100», «NN de 100», porcentaje de puntuación y
 * «nivel medio/alto/bajo» de un texto del informe (informes ya
 * generados con el motor antiguo o redactados por IA). Se aplica a
 * todo el informe al renderizar: ninguna sección muestra /100.
 */
export function stripEvidenceScores(text: string): string {
  return (text ?? '')
    .replace(/\s*\(\d+\s*\/\s*100\)/g, '')
    .replace(/un resultado de \d+\s*\/\s*100/g, 'la evidencia observada')
    .replace(/resultado destacado \(\d+\s*\/\s*100\)/g, 'evidencia sólida')
    .replace(/La puntuación de \d+\s*\/\s*100 en/g, 'La evidencia inicial en')
    .replace(/puntuación global de empleabilidad de \d+\s*\/\s*100/g, 'evidencia observada en las actividades')
    .replace(/puntuación global de \d+\s*\/\s*100/g, 'evidencia observada en las actividades')
    .replace(/nota global de \d+\s*\/\s*100/gi, 'evidencia observada en las actividades')
    .replace(/\d+\s*\/\s*100/g, '')
    .replace(/\d+\s+de\s+100\b/g, 'la banda de evidencia')
    .replace(/de nivel (medio|alto|bajo) en esta dimensión/g, 'en esta dimensión')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();
}

/**
 * Limpia un texto libre del informe al renderizar: sin /100 y, si
 * contiene frases sesgadas antiguas, se sustituye por el texto
 * neutro de la competencia (o se descarta si no hay competencia).
 */
export function cleanReportText(text: string, skillName?: string, score?: number): string {
  const cleaned = stripEvidenceScores(text ?? '');
  if (!hasBiasedPhrase(cleaned)) return cleaned;
  if (skillName && typeof score === 'number') return evidenceText(skillName, score);
  return '';
}
