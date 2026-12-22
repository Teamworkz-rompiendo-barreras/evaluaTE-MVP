"""EV-12: el PDF del informe debe ser accesible (etiquetado + idioma)."""
import io
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

weasyprint = pytest.importorskip("weasyprint")
from pypdf import PdfReader

from backend.pdf_accessible import build_accessible_report_pdf, build_report_html

REPORT = {
    "datos_personales": {"Nombre": "Persona de prueba", "Email": "prueba@example.com"},
    "puntuacion_global": 62,
    "interpretacion_global": "Perfil funcional.",
    "resumen_ejecutivo": "Resumen de prueba.",
    "perfil_competencias": [
        {"categoria": "Interpersonales", "competencias": [
            {"nombre": "Comunicación", "puntuacion": 72, "explicacion": "Explicación."}]}
    ],
    "fortalezas_principales": [],
    "areas_mejora": [],
    "analisis_cv": {"resumen": "CV correcto.", "ats_compatibilidad": 80,
                    "ats_explicacion": "Legible.", "valoraciones": {"formato": 4}},
    "recomendaciones": [],
    "mensaje_final": "Ánimo.",
    "metodo_generacion": "reglas",
}


def test_html_semantico_con_idioma():
    html = build_report_html(REPORT, "Persona de prueba")
    assert '<html lang="es">' in html
    assert "<h1>" in html and "<h2>" in html
    assert 'scope="row"' in html
    assert "Cómo se ha generado este informe" in html


def test_html_sin_indice_global_ni_100():
    html = build_report_html(REPORT, "Persona de prueba")
    assert "/100" not in html
    assert "de 100" not in html
    assert "Índice global" not in html
    assert "Compatibilidad alta" in html  # ATS en banda, sin porcentaje
    assert "80" not in html.split("Compatibilidad estimada")[1].split("</p>")[0]


def test_pdf_etiquetado_con_idioma():
    pdf = build_accessible_report_pdf(REPORT, "Persona de prueba")
    reader = PdfReader(io.BytesIO(pdf))
    root = reader.trailer["/Root"]
    assert "/StructTreeRoot" in root
    assert "/MarkInfo" in root
    assert str(root.get("/Lang")) == "es"
    assert reader.metadata.title
