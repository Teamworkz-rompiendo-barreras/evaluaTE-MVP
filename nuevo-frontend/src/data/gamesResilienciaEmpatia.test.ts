import test from 'node:test';
import assert from 'node:assert/strict';
import { games } from './games.ts';
import { bandForSkill } from '../utils/evidenceBands.ts';

// Escenas reescritas de Resiliencia y Empatía (propuesta aprobada por
// Ester el 2026-12-22): práctica sin puntuar + 5 escenas puntuables,
// 4 opciones defendibles, evidencia 0-2 (máximo 10), sin emojis en
// las opciones y feedback neutro. Adulto y empleable, nunca infantil.

for (const id of ['resilience-flexibility', 'empathy']) {
  test(`${id}: práctica + 5 escenas puntuables con evidencia 0-2`, () => {
    const game = games.find((g) => g.id === id);
    assert.ok(game, `existe ${id}`);
    const practice = game.scenes.filter((s) => s.practice);
    const scored = game.scenes.filter(
      (s) => !s.practice && s.id !== 'game-complete',
    );
    assert.equal(practice.length, 1);
    assert.equal(scored.length, 5);
    for (const scene of scored) {
      assert.equal(scene.options?.length, 4, scene.id);
      for (const option of scene.options ?? []) {
        assert.ok([0, 1, 2].includes(option.evidence ?? -1), option.id);
        assert.equal(option.score, (option.evidence ?? 0) * 50);
        assert.ok(!/\p{Extended_Pictographic}/u.test(option.text), option.text);
      }
      // Al menos una opción de evidencia clara y ninguna escena con
      // una única respuesta «buena» rodeada de caricaturas.
      const evidences = (scene.options ?? []).map((o) => o.evidence);
      assert.ok(evidences.filter((e) => e === 2).length >= 1, scene.id);
    }
    const complete = game.scenes.find((s) => s.id === 'game-complete');
    assert.match(complete?.description ?? '', /Respuesta guardada/);
  });
}

test('bandas de evidencia para Resiliencia y Empatía', () => {
  assert.equal(bandForSkill(90, 'Resiliencia y flexibilidad'), 'Evidencia sólida');
  assert.equal(bandForSkill(60, 'Empatía'), 'Evidencia funcional');
  assert.equal(bandForSkill(30, 'Empatía'), 'Evidencia inicial');
  assert.equal(bandForSkill(90, 'Liderazgo'), 'Sólido');
});

import { evidenceText, stripEvidenceScores, isEvidenceSkill } from '../utils/evidenceBands.ts';

test('prácticas propias y distintas por competencia', () => {
  const res = games.find((g) => g.id === 'resilience-flexibility');
  const emp = games.find((g) => g.id === 'empathy');
  const resPractice = res?.scenes.find((s) => s.practice);
  const empPractice = emp?.scenes.find((s) => s.practice);
  assert.ok(resPractice && empPractice);
  assert.notEqual(resPractice.description, empPractice.description);
});

test('informe: solo banda, sin /100 ni sesgo antiguo', () => {
  assert.ok(isEvidenceSkill('Empatía'));
  assert.ok(!isEvidenceSkill('Liderazgo'));
  for (const score of [90, 60, 30]) {
    assert.ok(!evidenceText('Empatía', score).includes('/100'));
    assert.ok(!evidenceText('Empatía', score).includes('señales no verbales'));
    assert.ok(!evidenceText('Resiliencia y flexibilidad', score).includes('/100'));
  }
  const limpio = stripEvidenceScores(
    'un resultado de 70/100 confirma un patrón de nivel alto en esta dimensión (70/100)',
  );
  assert.ok(!limpio.includes('/100'));
  assert.ok(!limpio.includes('nivel alto'));
});
