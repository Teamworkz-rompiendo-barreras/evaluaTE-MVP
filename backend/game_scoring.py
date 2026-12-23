# backend/game_scoring.py
"""
Puntuación de las actividades en el servidor.

El navegador envía las respuestas (una opción por escena) y aquí se
recalcula la puntuación de cada competencia con la misma clave que
usa el frontend. Así el informe no depende de una cifra calculada
en el navegador, que cualquiera puede cambiar antes de enviarla.

La clave vive en scoring_key.json y se genera desde
nuevo-frontend/src/data/games.ts; un test del frontend falla si
dejan de coincidir.
"""
import json
import math
import os
from functools import lru_cache
from typing import Any, Dict, List

_KEY_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "scoring_key.json")


@lru_cache(maxsize=1)
def load_scoring_key() -> Dict[str, Any]:
    with open(_KEY_PATH, encoding="utf-8") as handle:
        return json.load(handle)


def level_for_score(score: int) -> str:
    if score < 50:
        return "bajo"
    if score < 80:
        return "medio"
    return "alto"


def score_answers(answers: Any) -> List[Dict[str, Any]]:
    """Competencias puntuadas a partir de {actividad: {escena: opción}}.

    Solo cuentan las situaciones puntuables de la clave y la media se hace
    sobre todas ellas: una escena sin responder o con una opción que no
    le pertenece vale 0, así que responder una sola no da la nota
    máxima. Una actividad sin ninguna respuesta no aparece: no se
    inventa evidencia.
    """
    if not isinstance(answers, dict):
        return []
    results: List[Dict[str, Any]] = []
    for game_id, info in load_scoring_key().items():
        game_answers = answers.get(game_id)
        if not isinstance(game_answers, dict):
            continue
        total = 0
        answered = 0
        for scene_id, options in info["scenes"].items():
            option_id = game_answers.get(scene_id)
            if not isinstance(option_id, str) or not option_id:
                continue
            answered += 1
            total += int(options.get(option_id, 0))
        if answered == 0 or not info["scenes"]:
            continue
        # Mismo redondeo que Math.round del navegador (mitades hacia arriba).
        score = int(math.floor(total / len(info["scenes"]) + 0.5))
        results.append({
            "skill": info["skill"],
            "score": score,
            "level": level_for_score(score),
            "confidence": score,
        })
    return results
