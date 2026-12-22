# backend/pii_masking.py
"""Quita datos de contacto e identidad de un texto antes de enviarlo a la IA.

Es una reducción de datos, no una anonimización: empresas, centros de
estudio y fechas siguen en el texto porque el informe los necesita.
"""
import re

_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_URL = re.compile(r"(?:https?://|www\.)\S+|\b(?:linkedin\.com|github\.com)/\S+", re.IGNORECASE)
# DNI (8 cifras + letra) y NIE (X/Y/Z + 7 cifras + letra), con o sin guion.
_ID = re.compile(r"\b(?:[XYZxyz][\s-]?\d{7}|\d{8})[\s-]?[A-Za-z]\b")
# Teléfonos: de 9 a 13 cifras con separadores y prefijo opcional.
_PHONE = re.compile(r"(?<![\w/])(?:\+|00)?\d(?:[\s().-]{0,2}\d){8,12}(?![\w/])")
# Partículas que no identifican a nadie por sí solas.
_NAME_PARTICLES = {"de", "del", "la", "las", "los", "el", "y", "da", "do", "dos", "san", "santa"}
_GENERIC_NAMES = {"candidato", "candidata", "usuario", "usuaria", "el candidato", ""}


def mask_pii_data(text: str, candidate_name: str) -> str:
    if not text:
        return ""

    out = _EMAIL.sub("[EMAIL_OCULTO]", text)
    out = _URL.sub("[ENLACE_OCULTO]", out)
    # El documento de identidad va antes que el teléfono: si no, el
    # patrón de teléfono se come las cifras y deja la letra suelta.
    out = _ID.sub("[ID_OCULTO]", out)
    out = _PHONE.sub("[TELÉFONO_OCULTO]", out)

    name = (candidate_name or "").strip()
    if name.lower() not in _GENERIC_NAMES:
        # Primero el nombre completo y después cada nombre o apellido
        # por separado: en un CV suelen aparecer en otro orden.
        out = re.sub(rf"(?<!\w){re.escape(name)}(?!\w)", "[CANDIDATO]", out, flags=re.IGNORECASE)
        for part in re.split(r"[\s,]+", name):
            if len(part) >= 3 and part.lower() not in _NAME_PARTICLES:
                out = re.sub(rf"(?<!\w){re.escape(part)}(?!\w)", "[CANDIDATO]", out, flags=re.IGNORECASE)
        out = re.sub(r"\[CANDIDATO\](?:\s+\[CANDIDATO\])+", "[CANDIDATO]", out)

    return out
