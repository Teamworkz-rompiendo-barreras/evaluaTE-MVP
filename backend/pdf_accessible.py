"""EV-12: PDF accesible del informe generado con WeasyPrint.

Genera un PDF etiquetado (árbol de estructura, idioma declarado,
encabezados y listas reales) desde HTML semántico, en lugar del PDF
sin etiquetar de ReportLab. Si WeasyPrint no está disponible o falla,
pdf_service usa el generador anterior como fallback.
"""
from __future__ import annotations

import html
import logging
from typing import Any

logger = logging.getLogger(__name__)


def _e(value: Any) -> str:
    return html.escape(str(value or ""), quote=True)


def _band(score: Any) -> str:
    """Banda de evidencia (sólida 8-10, funcional 5-7, inicial 0-4)."""
    try:
        s = int(score)
    except (TypeError, ValueError):
        return "Evidencia inicial"
    return "Evidencia sólida" if s >= 80 else "Evidencia funcional" if s >= 50 else "Evidencia inicial"


def _ats_band(score: Any) -> str:
    try:
        s = float(score or 0)
    except (TypeError, ValueError):
        s = 0
    return "Compatibilidad alta" if s >= 75 else "Compatibilidad funcional" if s >= 50 else "Compatibilidad a reforzar"


def _list(items: Any) -> str:
    if not isinstance(items, list) or not items:
        return ""
    lis = "".join(f"<li>{_e(i)}</li>" for i in items if str(i).strip())
    return f"<ul>{lis}</ul>" if lis else ""


def build_report_html(report: dict, candidate_name: str) -> str:
    # Informes ya guardados o de IA: solo bandas, sin «NN/100».
    try:
        from backend.deterministic_report import apply_evidence_bands
    except ImportError:
        from deterministic_report import apply_evidence_bands
    report = apply_evidence_bands(dict(report or {}))
    datos = report.get("datos_personales") or {}
    metodo = report.get("metodo_generacion")

    datos_rows = "".join(
        f'<tr><th scope="row">{_e(k)}</th><td>{_e(v)}</td></tr>'
        for k, v in datos.items()
    ) if isinstance(datos, dict) else ""

    competencias_html = ""
    for grupo in report.get("perfil_competencias") or []:
        if not isinstance(grupo, dict):
            continue
        competencias_html += f"<h3>{_e(grupo.get('categoria'))}</h3>"
        for comp in grupo.get("competencias") or []:
            if not isinstance(comp, dict):
                continue
            score = comp.get("puntuacion") or 0
            competencias_html += (
                f"<h4>{_e(comp.get('nombre'))}: {_e(comp.get('nivel') or _band(score))}</h4>"
                f"<p>{_e(comp.get('explicacion'))}</p>"
            )

    fortalezas_html = "".join(
        f"<h3>{_e(f.get('nombre'))}</h3><p>{_e(f.get('explicacion_practica'))}</p>"
        for f in (report.get("fortalezas_principales") or []) if isinstance(f, dict)
    )

    mejoras_html = ""
    for m in report.get("areas_mejora") or []:
        if not isinstance(m, dict):
            continue
        mejoras_html += (
            f"<h3>{_e(m.get('nombre'))}</h3>"
            f"<p>{_e(m.get('porque_afecta'))}</p>"
            f"<p>{_e(m.get('como_mejorar'))}</p>"
            f"{_list(m.get('acciones_concretas'))}"
        )

    juegos_html = ""
    for juego in report.get("resultados_juegos") or []:
        if not isinstance(juego, dict):
            continue
        juegos_html += (
            f"<h3>{_e(juego.get('juego'))}: {_e(juego.get('resultado'))}</h3>"
            f"<p>{_e(juego.get('que_mide'))}</p>"
            f"<p>{_e(juego.get('interpretacion'))}</p>"
            f"<p>{_e(juego.get('aplicacion_entrevista'))}</p>"
        )

    cv = report.get("analisis_cv") or {}
    valoraciones = cv.get("valoraciones") or {}
    cv_rows = "".join(
        f'<tr><th scope="row">{_e(k.replace("_", " ").title())}</th><td>{_e(v)} de 5</td></tr>'
        for k, v in valoraciones.items()
    ) if isinstance(valoraciones, dict) else ""

    recomendaciones_html = ""
    for rec in report.get("recomendaciones") or []:
        if isinstance(rec, dict):
            recomendaciones_html += f"<h3>{_e(rec.get('titulo'))}</h3><p>{_e(rec.get('descripcion'))}</p>"

    metodo_txt = (
        "con ayuda de un modelo de inteligencia artificial que redacta los textos a partir de esos datos"
        if metodo == "ia"
        else "con reglas fijas de redacción (sin inteligencia artificial generativa)"
    )

    return f"""<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>Informe de empleabilidad EvaluaTE — {_e(candidate_name)}</title>
<style>
  @page {{ size: A4; margin: 2cm; @bottom-center {{ content: "EvaluaTE · Teamworkz — página " counter(page) " de " counter(pages); font-size: 9pt; color: #555; }} }}
  body {{ font-family: "Atkinson Hyperlegible", "DejaVu Sans", sans-serif; font-size: 11pt; line-height: 1.5; color: #1a1a1a; }}
  h1 {{ color: #14213d; font-size: 22pt; }}
  h2 {{ color: #5b21b6; font-size: 15pt; border-bottom: 2px solid #5b21b6; padding-bottom: 4px; margin-top: 28px; }}
  h3 {{ color: #14213d; font-size: 12pt; margin-top: 16px; }}
  h4 {{ font-size: 11pt; margin: 12px 0 4px; }}
  table {{ border-collapse: collapse; width: 100%; margin: 12px 0; }}
  th, td {{ border: 1px solid #bbb; padding: 6px 8px; text-align: left; }}
  th {{ background: #eef2ff; }}
  .global {{ font-size: 20pt; font-weight: bold; color: #14213d; }}
  .nota {{ background: #f5f3ff; border-left: 4px solid #5b21b6; padding: 10px 14px; }}
</style>
</head>
<body>
<header>
  <p>Teamworkz · EvaluaTE</p>
  <h1>Informe profesional de empleabilidad</h1>
  <p>Persona candidata: {_e(candidate_name)}</p>
</header>

<section>
  <h2>Resumen de evidencia por competencias</h2>
  <p>{_e(report.get('interpretacion_global') or report.get('resumen_evidencia'))}</p>
  <p>Cada competencia se lee por separado con su banda de evidencia (sólida, funcional o inicial), a partir de 5 escenas tras un ejemplo de práctica que no puntúa. No hay una nota global que las promedie. Es orientación para tu búsqueda de empleo, no una medición clínica ni psicométrica.</p>
</section>

<section>
  <h2>Resumen</h2>
  <p>{_e(report.get('resumen_ejecutivo'))}</p>
</section>

<section>
  <h2>Datos personales</h2>
  <table><caption>Datos de contacto registrados</caption>{datos_rows}</table>
</section>

<section>
  <h2>Perfil de competencias</h2>
  <p>Bandas de evidencia según tus respuestas en las escenas: evidencia inicial, evidencia funcional y evidencia sólida. Describen la evidencia observada, no a la persona.</p>
  {competencias_html}
</section>

<section>
  <h2>Fortalezas principales</h2>
  {fortalezas_html}
</section>

<section>
  <h2>Áreas de mejora</h2>
  {mejoras_html}
</section>

<section>
  <h2>Análisis de tu CV</h2>
  <p>{_e(cv.get('resumen'))}</p>
  <p>Compatibilidad estimada con sistemas de filtrado (ATS): {_e(cv.get('ats_banda') or _ats_band(cv.get('ats_compatibilidad')))}. {_e(cv.get('ats_explicacion'))}</p>
  <table><caption>Valoración de tu CV por aspecto</caption>{cv_rows}</table>
  <h3>Puntos fuertes</h3>
  {_list(cv.get('puntos_fuertes'))}
  <h3>Aspectos a mejorar</h3>
  {_list(cv.get('aspectos_mejorar'))}
</section>

<section>
  <h2>Detalle por actividad</h2>
  {juegos_html}
</section>

<section>
  <h2>Recomendaciones</h2>
  {recomendaciones_html}
</section>

<section>
  <h2>Mensaje final</h2>
  <p>{_e(report.get('mensaje_final'))}</p>
</section>

<section class="nota">
  <h2>Cómo se ha generado este informe</h2>
  <p>Este informe se ha generado automáticamente a partir de tus respuestas en las actividades y de tu CV, {metodo_txt}.</p>
  <p>Las bandas de evidencia resumen tus respuestas en cada actividad (práctica sin puntuar y 5 escenas). Son una orientación para tu búsqueda de empleo: no predicen si conseguirás un trabajo y ninguna empresa decide solo con este informe. Si algo no te representa, puedes pedir revisión humana escribiendo a contacto@teamworkz.co.</p>
</section>
</body>
</html>"""


def build_accessible_report_pdf(report: dict, candidate_name: str = "Persona candidata") -> bytes:
    """PDF etiquetado PDF/UA cuando la versión de WeasyPrint lo permite."""
    from weasyprint import HTML  # import perezoso: fallback si no está

    html_doc = build_report_html(report, candidate_name)
    try:
        return HTML(string=html_doc).write_pdf(pdf_variant="pdf/ua-1")
    except TypeError:
        # Versiones antiguas sin pdf_variant: el PDF sigue llevando
        # estructura de encabezados y idioma desde el HTML.
        return HTML(string=html_doc).write_pdf()
