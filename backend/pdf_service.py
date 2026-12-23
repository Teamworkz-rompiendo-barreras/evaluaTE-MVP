# backend/pdf_service.py
"""Exportación del informe en PDF. La maquetación está en pdf_builder.py,
que solo se carga al exportar."""
import logging
from typing import Any, Dict

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response

try:
    from backend import accounts as acc
    from backend.auth import get_current_account
    from backend.auth_login import json_object
    from backend.errors import ApiError
except ImportError:  # pragma: no cover
    import accounts as acc
    from auth import get_current_account
    from auth_login import json_object
    from errors import ApiError

logger = logging.getLogger(__name__)
router = APIRouter()

# Un informe real ocupa unos 30 kB: esto solo frena envíos abusivos.
MAX_REPORT_CHARS = 400_000


def build_report_pdf(report: Dict[str, Any], candidate_name: str = "Persona candidata") -> bytes:
    try:
        from backend.pdf_builder import build_report_pdf as build
    except ImportError:  # pragma: no cover
        from pdf_builder import build_report_pdf as build
    return build(report, candidate_name)


@router.post("/api/export-pdf")
async def export_pdf(request: Request, account: Dict[str, Any] = Depends(get_current_account)):
    body = await json_object(request)
    report = body.get("report")
    if not report or not isinstance(report, dict):
        raise ApiError(400, "Falta el informe que quieres descargar.")
    if len(str(report)) > MAX_REPORT_CHARS:
        raise ApiError(413, "El informe es demasiado grande para exportarlo.")
    candidate_name = body.get("candidate_name")
    candidate_name = candidate_name if isinstance(candidate_name, str) else ""

    # Solo se exporta un informe cuya identidad sea la de la cuenta.
    datos = report.get("datos_personales") if isinstance(report.get("datos_personales"), dict) else {}
    lowered = {str(k).lower(): v for k, v in datos.items()}
    report_name = lowered.get("nombre") or candidate_name
    # «No especificado» y similares no son un correo que comparar.
    email = lowered.get("email") if acc.is_valid_email(str(lowered.get("email") or "")) else ""
    phone = lowered.get("whatsapp") or lowered.get("telefono") or lowered.get("teléfono")
    account_name = acc.normalize_name(acc.account_full_name(account))
    name_matches = bool(account_name) and acc.normalize_name(report_name) == account_name
    if (
        acc.contact_contradicts(account, email, phone)
        or acc.name_contradicts(account, report_name)
        or not (acc.contact_belongs(account, email, phone) or name_matches)
    ):
        raise ApiError(422, "El informe no pertenece a esta cuenta.")

    name = acc.account_full_name(account) or candidate_name or "Persona candidata"
    try:
        pdf_bytes = build_report_pdf(report, name)
    except Exception as exc:
        logger.error("Fallo al generar el PDF: %s", type(exc).__name__)
        raise ApiError(500, "No hemos podido generar el PDF. Inténtalo de nuevo.")
    try:
        from backend.pdf_builder import safe_filename_part
    except ImportError:  # pragma: no cover
        from pdf_builder import safe_filename_part
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="Informe_EvaluaTE_{safe_filename_part(name)}.pdf"'},
    )
