"""Lo que sale hacia la IA cuando está activada."""
import asyncio

from backend import report_engine
from backend.pii_masking import mask_pii_data

CV = (
    "RUIZ GARCÍA, Ana María\n"
    "DNI 12345678Z · NIE X-1234567-L\n"
    "ana.ruiz@correo.com · +34 612 345 678 · 943 12 34 56\n"
    "https://www.linkedin.com/in/ana-ruiz\n"
    "Auxiliar administrativa en Gestoría Bidasoa (2019-2023).\n"
)


def test_mascara_quita_contacto_e_identidad():
    out = mask_pii_data(CV, "Ana María Ruiz García")
    for leaked in ("Ana", "María", "Ruiz", "García", "12345678", "1234567", "correo.com",
                   "612", "943 12", "linkedin"):
        assert leaked.lower() not in out.lower(), leaked
    # No quedan letras sueltas del documento ni se rompe lo demás.
    assert "[ID_OCULTO]" in out and "OCULTO]Z" not in out and "OCULTO]L" not in out
    assert "Gestoría Bidasoa (2019-2023)" in out


def test_mascara_no_toca_fechas_ni_nombres_genericos():
    text = "Curso de 120 horas, 2021-2022. Nivel B2. Candidato con carné B."
    assert mask_pii_data(text, "Candidato") == text


def test_a_la_ia_no_llega_el_pdf_ni_el_nombre(monkeypatch):
    sent = {}

    async def fake_extract(_pdf):
        return {"raw_text": CV}

    async def fake_ai(pdf_bytes, prompt, api_key=None):
        sent["pdf"] = pdf_bytes
        sent["prompt"] = prompt
        return {"error": "sin red en los tests"}

    monkeypatch.setenv("ENABLE_AI_REPORT", "true")
    monkeypatch.setattr(report_engine, "extract_pdf_info", fake_extract)
    monkeypatch.setattr(report_engine, "analyze_multimodal_report", fake_ai)

    result = asyncio.run(report_engine.run_employability_analysis(
        pdf_bytes=b"%PDF-1.4 contenido",
        user_id="acc_prueba",
        games_data={"softSkills": [], "completedGames": []},
        prefs_data={},
        employability_score=50,
        level="funcional",
        lowest_skills_str="",
        candidate_name="Ana María Ruiz García",
    ))

    assert sent["pdf"] is None
    for leaked in ("Ruiz", "García", "12345678", "ana.ruiz", "612 345"):
        assert leaked not in sent["prompt"], leaked
    # La IA falló: el informe sale igualmente con el motor de reglas.
    assert result.get("status") != "error"


def test_cv_sin_texto_no_usa_la_ia(monkeypatch):
    called = []

    async def fake_extract(_pdf):
        return {"raw_text": "   "}

    async def fake_ai(*args, **kwargs):
        called.append(1)
        return {"error": "no debería llamarse"}

    monkeypatch.setenv("ENABLE_AI_REPORT", "true")
    monkeypatch.setattr(report_engine, "extract_pdf_info", fake_extract)
    monkeypatch.setattr(report_engine, "analyze_multimodal_report", fake_ai)

    asyncio.run(report_engine.run_employability_analysis(
        pdf_bytes=b"%PDF-1.4", user_id="acc_prueba",
        games_data={"softSkills": [], "completedGames": []}, prefs_data={},
        employability_score=50, level="funcional", lowest_skills_str="",
        candidate_name="Ana",
    ))
    assert called == []
