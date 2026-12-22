// Bandas del informe.
//
// Resiliencia y Empatía se puntúan por evidencia: 5 escenas, 0-2 por
// escena, máximo 10. En el informe se presentan SOLO con su banda
// (sólida 8-10, funcional 5-7, inicial 0-4) y un texto de estrategias
// observadas y ajustes útiles: nunca con un número sobre 100, que
// fingiría una precisión que 5 escenas no tienen. El resto de
// competencias mantiene las bandas orientativas 45/70 y su número.
const EVIDENCE_SKILLS = ['resiliencia', 'empatía', 'empatia'];

export function isEvidenceSkill(skillName?: string): boolean {
  const name = (skillName ?? '').toLowerCase();
  return EVIDENCE_SKILLS.some((s) => name.includes(s));
}

export function bandForSkill(score: number, skillName?: string): string {
  if (isEvidenceSkill(skillName)) {
    return score >= 80
      ? 'Evidencia sólida'
      : score >= 50
        ? 'Evidencia funcional'
        : 'Evidencia inicial';
  }
  return score >= 70 ? 'Sólido' : score >= 45 ? 'Funcional' : 'En desarrollo';
}

const EVIDENCE_TEXT: Record<string, Record<string, string>> = {
  resiliencia: {
    'Evidencia sólida':
      'En las escenas se observan estrategias claras para recuperar una vía de trabajo viable tras un cambio, un error o más carga: pedir la información que falta, ordenar por plazo, avisar y renegociar prioridades. Ayuda mantener esos canales disponibles en el puesto: cambios avisados por escrito, prioridades explícitas y margen para reorganizar la tarea.',
    'Evidencia funcional':
      'En las escenas aparecen estrategias útiles ante cambios, errores o más carga, aunque no en todas las situaciones: a veces se actúa sin pedir la información que falta o sin avisar. Ayudan los cambios avisados por escrito, una prioridad explícita cuando todo urge y poder renegociar la carga antes de saturarse.',
    'Evidencia inicial':
      'En las escenas se observan pocas estrategias todavía para retomar el trabajo tras un cambio, un error o más carga. No describe a la persona: describe estas respuestas. Ayudan instrucciones por escrito, cambios avisados con margen, una lista de prioridades y una persona de referencia para consultar sin interrumpir.',
  },
  empatia: {
    'Evidencia sólida':
      'En las escenas se observan estrategias claras de comprensión y apoyo en el trabajo: preguntar qué necesita la otra persona, ofrecer ayuda concreta o espacio, y reparar un problema sin culpar. Esas estrategias funcionan en atención a clientes y en equipo, también por canales escritos.',
    'Evidencia funcional':
      'En las escenas aparecen estrategias de apoyo útiles, aunque no siempre se comprueba qué necesita la otra persona antes de actuar. Ayuda poder preguntar directamente (también por escrito) y ofrecer opciones concretas de ayuda o de espacio.',
    'Evidencia inicial':
      'En las escenas se observan pocas estrategias todavía para apoyar a otra persona en el trabajo. No describe a la persona: describe estas respuestas. Ayudan guiones breves para situaciones frecuentes, poder responder por escrito y tiempo para preparar la respuesta.',
  },
};

/** Texto nuevo del informe para Resiliencia y Empatía (sin /100). */
export function evidenceText(skillName: string, score: number): string {
  const key = skillName.toLowerCase().includes('resiliencia')
    ? 'resiliencia'
    : 'empatia';
  return EVIDENCE_TEXT[key]?.[bandForSkill(score, skillName)] ?? '';
}

/**
 * Quita cualquier «NN/100» y «nivel medio/alto/bajo» de un texto que
 * habla de Resiliencia o Empatía (informes ya generados con el motor
 * antiguo). El resto de competencias no se toca.
 */
export function stripEvidenceScores(text: string): string {
  return text
    .replace(/\s*\(\d+\s*\/\s*100\)/g, '')
    .replace(/un resultado de \d+\s*\/\s*100/g, 'la evidencia observada')
    .replace(/resultado destacado \(\d+\s*\/\s*100\)/g, 'evidencia sólida')
    .replace(/La puntuación de \d+\s*\/\s*100 en/g, 'La evidencia inicial en')
    .replace(/\d+\s*\/\s*100/g, '')
    .replace(/de nivel (medio|alto|bajo) en esta dimensión/g, 'en esta dimensión')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
