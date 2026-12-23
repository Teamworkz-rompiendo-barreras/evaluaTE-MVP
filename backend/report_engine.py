# backend/report_engine.py
"""Generación y guardado del informe de empleabilidad.

El informe se redacta con reglas fijas (sin IA generativa) dentro de la
misma petición de /api/analyze: responde al instante y no depende de
servicios externos.
"""
import json
import logging
import uuid
from typing import Any, Dict, List, Optional

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

try:
    from backend import accounts as acc
    from backend.game_scoring import level_for_score
except ImportError:
    import accounts as acc
    from game_scoring import level_for_score

logger = logging.getLogger(__name__)


def build_report(pdf_bytes: Optional[bytes], soft_skills: List[Dict[str, Any]],
                 prefs_data: Dict[str, Any], employability_score: int,
                 candidate_name: str) -> Dict[str, Any]:
    """Informe completo. `pdf_bytes=None` significa que no se ha subido CV."""
    try:
        from backend.deterministic_report import generate_deterministic_report
    except ImportError:
        from deterministic_report import generate_deterministic_report

    report = generate_deterministic_report(
        pdf_bytes=pdf_bytes,
        games_data={"softSkills": soft_skills},
        prefs_data=prefs_data,
        employability_score=employability_score,
        candidate_name=candidate_name,
    )
    # Transparencia: el informe declara cómo se generó.
    report["metodo_generacion"] = "reglas"
    return report


def _ensure_user_row(engine, account_id: str) -> None:
    """Fila de usuario que enlaza los informes (sin correo real).

    Va en su propia transacción: si dos análisis de la misma cuenta
    llegan a la vez, el segundo encuentra la fila ya creada y sigue.
    """
    try:
        with engine.begin() as conn:
            known = conn.execute(text("SELECT id FROM users WHERE id = :id"), {"id": account_id}).fetchone()
            if not known:
                conn.execute(
                    text("INSERT INTO users (id, email) VALUES (:id, :email)"),
                    {"id": account_id, "email": f"{account_id}@guest.evalua.te"},
                )
    except IntegrityError:
        pass


def store_report(engine, account_id: str, report: Dict[str, Any],
                 prefs_data: Dict[str, Any], employability_score: int) -> None:
    """Guarda el consentimiento y una copia del informe en una sola
    transacción. Si falla, el informe se entrega igual."""
    try:
        _ensure_user_row(engine, account_id)
        with engine.begin() as conn:
            acc.insert_consent(conn, account_id, prefs_data.get("dataConsent"), prefs_data.get("gdprConsent"))
            conn.execute(
                text("INSERT INTO employability_reports (id, user_id, employability_score, level, report_json) "
                     "VALUES (:id, :u, :s, :l, :r)"),
                {
                    "id": str(uuid.uuid4()),
                    "u": account_id,
                    "s": int(employability_score),
                    "l": level_for_score(int(employability_score)),
                    "r": json.dumps(report, ensure_ascii=False, allow_nan=False),
                },
            )
    except Exception as exc:
        logger.error("No se pudo guardar el consentimiento ni la copia del informe: %s", type(exc).__name__)
