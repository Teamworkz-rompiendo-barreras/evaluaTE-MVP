import test from 'node:test';
import assert from 'node:assert/strict';
import { games } from './games.ts';
import {
  bandForSkill,
  isEvidenceSkill,
  evidenceText,
  evidenceDefinition,
  evidenceSummary,
  atsBand,
  stripEvidenceScores,
  cleanReportText,
} from '../utils/evidenceBands.ts';

// Escenas reescritas de las 10 competencias (propuesta aprobada por
// Ester el 2026-12-22): práctica propia sin puntuar + 5 situaciones
// puntuables, 4 opciones defendibles, evidencia 0-2 (máximo 10),
// subtítulo profesional, sin emojis en las opciones y feedback
// neutro. Adulto y empleable, nunca infantil.

const EXPECTED_IDS = [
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

test('las 10 competencias están presentes en orden', () => {
  assert.deepEqual(games.map((g) => g.id), EXPECTED_IDS);
});

for (const id of EXPECTED_IDS) {
  test(`${id}: práctica propia + 5 situaciones puntuables con evidencia 0-2`, () => {
    const game = games.find((g) => g.id === id);
    assert.ok(game, `existe ${id}`);
    // Subtítulo profesional: qué se observa en el trabajo.
    assert.match(game.subtitle, /^.{10,}$/, game.subtitle);
    assert.doesNotMatch(game.subtitle, /^Día \d/);
    const practice = game.scenes.filter((s) => s.practice);
    const scored = game.scenes.filter(
      (s) => !s.practice && s.id !== 'game-complete',
    );
    assert.equal(practice.length, 1);
    assert.equal(scored.length, 5);
    // La práctica es la primera escena y también tiene 4 opciones.
    assert.equal(game.scenes[0]?.practice, true);
    assert.equal(practice[0]?.options?.length, 4);
    for (const option of practice[0]?.options ?? []) {
      assert.equal(option.score, 0, 'la práctica no puntúa');
      assert.ok(!/\p{Extended_Pictographic}/u.test(option.text), option.text);
    }
    scored.forEach((scene, index) => {
      assert.equal(scene.title, `Situación ${index + 1} de 5`);
      assert.equal(scene.type, 'choice', 'sin arrastrar: radios reales');
      assert.equal(scene.options?.length, 4, scene.id);
      for (const option of scene.options ?? []) {
        assert.ok([0, 1, 2].includes(option.evidence ?? -1), option.id);
        assert.equal(option.score, (option.evidence ?? 0) * 50);
        assert.ok(!/\p{Extended_Pictographic}/u.test(option.text), option.text);
      }
      // Al menos una opción de evidencia clara y ninguna escena con
      // una única respuesta «buena» rodeada de caricaturas: siempre
      // hay opciones parciales defendibles o varias claras.
      const evidences = (scene.options ?? []).map((o) => o.evidence);
      assert.ok(evidences.filter((e) => e === 2).length >= 1, scene.id);
      assert.ok(
        evidences.filter((e) => e === 1).length >= 1 ||
          evidences.filter((e) => e === 2).length >= 2,
        scene.id,
      );
      // Máximo alcanzable por competencia: 10 (5 situaciones x 2).
    });
    const complete = game.scenes.find((s) => s.id === 'game-complete');
    assert.match(complete?.description ?? '', /Actividad terminada\. Tus respuestas están guardadas\./);
    // Cierre sin radio falso «Volver al menú»: la pantalla final es de botones.
    assert.deepEqual(complete?.options, []);
    assert.ok(!/¡|felicidades|enhorabuena|muy bien/i.test(complete?.description ?? ''));
  });
}

test('cada práctica es propia y distinta', () => {
  const descriptions = games.map(
    (g) => g.scenes.find((s) => s.practice)?.description,
  );
  assert.equal(new Set(descriptions).size, 10);
});

test('bandas de evidencia para las 10 competencias', () => {
  for (const game of games) {
    assert.ok(isEvidenceSkill(game.softSkill), game.softSkill);
    assert.equal(bandForSkill(90, game.softSkill), 'Evidencia sólida');
    assert.equal(bandForSkill(80, game.softSkill), 'Evidencia sólida');
    assert.equal(bandForSkill(60, game.softSkill), 'Evidencia funcional');
    assert.equal(bandForSkill(50, game.softSkill), 'Evidencia funcional');
    assert.equal(bandForSkill(40, game.softSkill), 'Evidencia inicial');
    assert.ok(evidenceDefinition(game.softSkill).length > 40, game.softSkill);
    for (const score of [90, 60, 30]) {
      const text = evidenceText(game.softSkill, score);
      assert.ok(text.length > 80, `${game.softSkill} ${score}`);
      assert.ok(!text.includes('/100'), text);
      assert.ok(!/señales no verbales|parálisis|resistencia pasiva|puntos ciegos/i.test(text), text);
    }
  }
});

test('sin índice global: el resumen cuenta bandas', () => {
  const summary = evidenceSummary([90, 60, 30, 85]);
  assert.match(summary, /evidencia sólida en 2 competencias/);
  assert.match(summary, /evidencia funcional en 1 competencia/);
  assert.match(summary, /evidencia inicial en 1 competencia/);
  assert.ok(!summary.includes('/100'));
});

test('ATS en banda, sin porcentaje', () => {
  assert.equal(atsBand(80), 'Compatibilidad alta');
  assert.equal(atsBand(60), 'Compatibilidad funcional');
  assert.equal(atsBand(30), 'Compatibilidad a reforzar');
});

test('informe guardado o de IA: limpieza sin /100 ni sesgo antiguo', () => {
  const limpio = stripEvidenceScores(
    'un resultado de 70/100 confirma un patrón de nivel alto en esta dimensión (70/100)',
  );
  assert.ok(!limpio.includes('/100'));
  assert.ok(!limpio.includes('nivel alto'));
  // Texto sesgado antiguo: se sustituye por el texto nuevo de la competencia.
  const sustituido = cleanReportText(
    'Capta señales no verbales (85/100) y muestra resistencia pasiva.',
    'Liderazgo',
    90,
  );
  assert.ok(!sustituido.includes('señales no verbales'));
  assert.ok(!sustituido.includes('/100'));
  assert.match(sustituido, /coordinación/);
  // Texto libre con índice global antiguo: sin /100.
  const global = cleanReportText(
    'La puntuación global de 70/100 sitúa el perfil en un nivel de empleabilidad alto.',
  );
  assert.ok(!global.includes('/100'));
});
