// Bandas del informe.
//
// Resiliencia y Empatía se puntúan por evidencia: 5 escenas, 0-2 por
// escena, máximo 10 (expresado como score 0-100). Sus bandas describen
// la evidencia observada en las respuestas, no a la persona:
// evidencia sólida (8-10), funcional (5-7), inicial (0-4).
// El resto de competencias mantiene las bandas orientativas 45/70.
const EVIDENCE_SKILLS = ['resiliencia', 'empatía', 'empatia'];

export function bandForSkill(score: number, skillName?: string): string {
  const name = (skillName ?? '').toLowerCase();
  if (EVIDENCE_SKILLS.some((s) => name.includes(s))) {
    return score >= 80
      ? 'Evidencia sólida'
      : score >= 50
        ? 'Evidencia funcional'
        : 'Evidencia inicial';
  }
  return score >= 70 ? 'Sólido' : score >= 45 ? 'Funcional' : 'En desarrollo';
}
