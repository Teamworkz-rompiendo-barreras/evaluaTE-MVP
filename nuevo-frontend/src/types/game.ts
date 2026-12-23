// src/types/game.ts

/** Escena de una actividad: una situación con sus respuestas. */
export interface GameScene {
  id: string;
  title: string;
  description: string;
  type: 'choice';
  options?: GameOption[];
  /** Escena de práctica: se responde igual, pero no puntúa. */
  practice?: boolean;
  nextSceneId?: string;
}

export interface GameOption {
  id: string;
  text: string;
  score: number; // 0-100
  /** Evidencia 0-2 (score = evidence * 50). */
  evidence?: 0 | 1 | 2;
}

/** Respuesta dada en una escena. */
export interface GameLog {
  sceneId: string;
  selectedOptionId?: string;
  timeSpent: number; // en milisegundos
  helpUsed: boolean;
  adaptations: string[];
  timestamp: Date;
}

/** Resultado de una actividad terminada. */
export interface SoftSkill {
  id: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  gameId: string;
  level: 'bajo' | 'medio' | 'alto';
  score: number; // 0-100
  confidence: number; // 0-1
  logs: GameLog[];
}

export interface Game {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  softSkill: string;
  day: string;
  scenario: string;
  icon: string;
  color: string;
  scenes: GameScene[];
  completed: boolean;
  score?: number;
  logs: GameLog[];
}
