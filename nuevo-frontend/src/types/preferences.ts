// src/types/preferences.ts

/**
 * Preferencias laborales que guarda el paso 2. El tipo de trabajo
 * va en `areas[0]`; las cuentas más antiguas lo guardaban como texto.
 */
export interface JobPreference {
  areas: string[];
  needs: string[];
  workMode?: 'remoto' | 'presencial' | 'híbrido';
  availability?: 'mañana' | 'tarde' | 'completa';
  willingToRelocate: boolean;
  hasDisabilityCert: boolean;
}

/** Resultado de una competencia evaluada. */
export interface SoftSkillResult {
  skill: string;
  score: number;
  level: 'bajo' | 'medio' | 'alto';
  confidence: number;
}
