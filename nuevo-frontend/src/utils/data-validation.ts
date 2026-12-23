import type { SoftSkillResult } from '@/types/preferences';

const LEVELS = ['alto', 'medio', 'bajo'];

function isValidSoftSkill(skill: unknown): skill is {
  skill: string;
  score: number;
  level: SoftSkillResult['level'];
  confidence?: number;
} {
  if (!skill || typeof skill !== 'object') return false;
  const s = skill as { skill?: unknown; score?: unknown; level?: unknown };
  return (
    typeof s.skill === 'string' &&
    typeof s.score === 'number' &&
    typeof s.level === 'string' &&
    LEVELS.includes(s.level)
  );
}

/**
 * Se queda con los resultados de competencias bien formados. Lo
 * guardado en la cuenta puede venir de versiones anteriores.
 */
export function filterValidSoftSkills(skills: unknown): SoftSkillResult[] {
  if (!Array.isArray(skills)) return [];
  return skills.filter(isValidSoftSkill).map((skill) => ({
    skill: skill.skill,
    score: skill.score,
    level: skill.level,
    confidence: skill.confidence || 0.8,
  }));
}
