// Nombre visible de cada actividad a partir de su identificador.
export const GAME_NAME_MAP: Record<string, string> = {
  'decision-making': 'Toma de decisiones',
  'analytical-thinking': 'Pensamiento analítico',
  'creativity': 'Creatividad',
  'social-influence': 'Influencia social',
  'curiosity-learning': 'Curiosidad y aprendizaje',
  'resilience-flexibility': 'Resiliencia y flexibilidad',
  'self-awareness': 'Autoconciencia',
  'empathy': 'Empatía',
  'critical-thinking': 'Pensamiento crítico',
  'leadership': 'Liderazgo',
  'softskills-evaluated': 'Evaluación de competencias',
};

// Identificadores de las diez actividades, en su orden. Están aquí,
// fuera de los textos de las situaciones, para que quien solo necesita
// saber cuáles hay (la puerta de las rutas) no cargue todas las
// escenas al abrir la aplicación.
export const GAME_IDS: readonly string[] = [
  'decision-making',
  'analytical-thinking',
  'creativity',
  'social-influence',
  'curiosity-learning',
  'resilience-flexibility',
  'self-awareness',
  'empathy',
  'critical-thinking',
  'leadership',
];

/** ¿Están terminadas las diez actividades? */
export function allGamesCompleted(completedGames: readonly string[]): boolean {
  return GAME_IDS.every((id) => completedGames.includes(id));
}
