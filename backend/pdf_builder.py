# backend/pdf_builder.py
"""
Maquetación del informe en PDF con ReportLab (Python puro, sin navegador).

Este módulo solo se importa al exportar: ReportLab es pesado y el resto
de la API no lo necesita.

Colores de marca: violeta #5137e4, marino #1c2340 y amarillo #f2d680.
Todo el texto supera un contraste de 4,5:1 sobre su fondo.

El PDF sale etiquetado (ver pdf_tags.py) y con las fuentes incrustadas.
"""
import logging
import os
import re
import unicodedata
from datetime import datetime, timezone
from io import BytesIO
import math
from typing import Any, Dict, List, Optional
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import cm
from reportlab.pdfbase import pdfmetrics
from reportlab.platypus import (
    CondPageBreak, Flowable, KeepTogether, SimpleDocTemplate, Spacer, Table, TableStyle,
)

try:
    from backend.deterministic_report import apply_evidence_bands, ats_band
    from backend.pdf_tags import (
        TaggedFigure, TaggedCanvas, TaggedParagraph, build_tree, open_artifact, pagination_artifact, write_structure,
    )
except ImportError:  # pragma: no cover
    from deterministic_report import apply_evidence_bands, ats_band
    from pdf_tags import (
        TaggedFigure, TaggedCanvas, TaggedParagraph, build_tree, open_artifact, pagination_artifact, write_structure,
    )

VIOLETA_HEX = "#5137e4"
MARINO_HEX = "#1c2340"
AMARILLO_HEX = "#f2d680"
GRIS_HEX = "#555b73"          # marino aclarado; 6,6:1 sobre blanco

VIOLETA = colors.HexColor(VIOLETA_HEX)
MARINO = colors.HexColor(MARINO_HEX)
AMARILLO = colors.HexColor(AMARILLO_HEX)
GRIS = colors.HexColor(GRIS_HEX)
FONDO = colors.HexColor("#f7f7fb")
BORDE = colors.HexColor("#dcdde8")
FONDO_VIOLETA = colors.HexColor("#f3f1fe")
BORDE_VIOLETA = colors.HexColor("#cfc8f8")
FONDO_AMARILLO = colors.HexColor("#fdf9e7")
WHITE = colors.white

CARD_PADDING = 10
PAGE_WIDTH = A4[0] - 4 * cm

_FONT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fonts")
logger = logging.getLogger(__name__)

# Por orden de preferencia. Liberation Sans tiene las mismas medidas que
# Helvetica; DejaVu Sans cubre más alfabetos y es la reserva.
_FAMILIES = ("LiberationSans", "DejaVuSans")
_FILES = {
    "LiberationSans": ("LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf"),
    "DejaVuSans": ("DejaVuSans.ttf", "DejaVuSans-Bold.ttf"),
}
_loaded_fonts: Optional[List[str]] = None


def _load_fonts() -> List[str]:
    """Registra una vez las familias disponibles en backend/fonts."""
    global _loaded_fonts
    if _loaded_fonts is None:
        from reportlab.pdfbase.ttfonts import TTFont

        loaded = []
        for family in _FAMILIES:
            regular, bold = (os.path.join(_FONT_DIR, name) for name in _FILES[family])
            if not (os.path.isfile(regular) and os.path.isfile(bold)):
                continue
            try:
                pdfmetrics.registerFont(TTFont(family, regular))
                pdfmetrics.registerFont(TTFont(family + "-Bold", bold))
                pdfmetrics.registerFontFamily(
                    family, normal=family, bold=family + "-Bold", italic=family, boldItalic=family + "-Bold")
                loaded.append(family)
            except Exception as exc:
                logger.warning("No se pudo cargar la fuente %s: %s", family, type(exc).__name__)
        _loaded_fonts = loaded
    return _loaded_fonts


def _pick_font(sample: str) -> Optional[str]:
    """La primera familia que tenga todos los caracteres; si ninguna, la
    que menos deje fuera."""
    families = _load_fonts()
    chars = {ord(ch) for ch in sample if not ch.isspace() and unicodedata.category(ch)[0] != "C"}
    if not families:
        return None
    return min(families, key=lambda f: len(chars.difference(pdfmetrics.getFont(f).face.charToGlyph)))


def _all_strings(value: Any):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from _all_strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _all_strings(item)


# Etiqueta de cada estilo; el resto son párrafos (P).
_ROLES = {"CoverTitle": "H1", "Section": "H2", "FinalTitle": "H2", "SubSection": "H3"}


class _Builder:
    """Estado de una exportación: fuentes, estilos y limpieza de texto."""

    def __init__(self, report: Dict[str, Any], candidate_name: str):
        sample = "".join(_all_strings(report)) + candidate_name
        family = _pick_font(unicodedata.normalize("NFKC", sample))
        # Sin archivos de fuente el informe sale igualmente, con Helvetica
        # sin incrustar (no válido para PDF/UA).
        self.font = family or "Helvetica"
        self.bold = family + "-Bold" if family else "Helvetica-Bold"
        self.glyphs = pdfmetrics.getFont(self.font).face.charToGlyph if family else None
        base = dict(fontName=self.font, textColor=MARINO, fontSize=10, leading=14)
        self.styles = {
            "Body": ParagraphStyle("Body", spaceAfter=6, **base),
            "Cell": ParagraphStyle("Cell", **{**base, "leading": 13.5}),
            "Bullet": ParagraphStyle("Bullet", leftIndent=14, bulletIndent=3, bulletFontName=self.font, **{**base, "leading": 13.5}),
            "Meta": ParagraphStyle("Meta", **{**base, "fontSize": 9, "leading": 12, "textColor": GRIS}),
            "Center": ParagraphStyle("Center", alignment=1, **{**base, "fontSize": 9, "leading": 12}),
            "SubSection": ParagraphStyle("SubSection", spaceBefore=8, spaceAfter=4,
                                         **{**base, "fontName": self.bold, "fontSize": 11}),
            "Section": ParagraphStyle("Section", **{**base, "fontName": self.bold, "fontSize": 13.5,
                                                    "leading": 16, "textColor": VIOLETA}),
            "CoverTitle": ParagraphStyle("CoverTitle", spaceAfter=2, **{**base, "fontName": self.bold,
                                                                        "fontSize": 22, "leading": 26, "textColor": WHITE}),
            "CoverName": ParagraphStyle("CoverName", spaceAfter=2, **{**base, "fontSize": 13, "leading": 16,
                                                                      "textColor": WHITE}),
            "CoverMeta": ParagraphStyle("CoverMeta", **{**base, "fontSize": 9, "leading": 12, "textColor": AMARILLO}),
            "CoverSide": ParagraphStyle("CoverSide", alignment=1, **{**base, "fontSize": 8, "leading": 11,
                                                                     "textColor": WHITE}),
            "Final": ParagraphStyle("Final", **{**base, "fontSize": 11, "leading": 16, "textColor": WHITE}),
            "FinalTitle": ParagraphStyle("FinalTitle", **{**base, "fontName": self.bold, "fontSize": 13.5,
                                                          "leading": 16, "textColor": AMARILLO}),
        }

    def text(self, value: Any) -> str:
        """Texto plano seguro: normalizado, con los caracteres que la
        fuente no tiene sustituidos por «?» y escapado para ReportLab."""
        raw = unicodedata.normalize("NFKC", "" if value is None else str(value))
        raw = "".join(ch if ch in "\n\t" or unicodedata.category(ch)[0] != "C" else " " for ch in raw)
        if self.glyphs is not None:
            raw = "".join(ch if ch in "\n\t " or ord(ch) in self.glyphs else "?" for ch in raw)
        else:
            raw = raw.encode("cp1252", "replace").decode("cp1252")
        return escape(raw)

    def bold_text(self, value: Any) -> str:
        return f'<font name="{self.bold}">{self.text(value)}</font>'

    def markup(self, markup: str, style: str = "Cell", role: Optional[str] = None) -> TaggedParagraph:
        """Párrafo a partir de marcado propio (ya escapado con `text`).
        `role` es su etiqueta en el PDF; por defecto, la del estilo."""
        paragraph = TaggedParagraph(markup, self.styles[style])
        paragraph.role = role or _ROLES.get(style, "P")
        return paragraph

    def p(self, value: Any, style: str = "Body", role: Optional[str] = None) -> TaggedParagraph:
        """Párrafo de texto de terceros: nunca se interpreta como marcado."""
        return self.markup(self.text(value), style, role)

    def bullets(self, items: Any) -> List[TaggedParagraph]:
        paragraphs = []
        for item in (items if isinstance(items, list) else []):
            if item:
                paragraph = self.p(item, "Bullet", "LI")
                paragraph.bullet = "•"
                paragraphs.append(paragraph)
        return paragraphs


class _Bookmark(Flowable):
    """Entrada del índice del PDF, para saltar de un apartado a otro."""

    def __init__(self, title: str, key: str):
        super().__init__()
        self.title, self.key = title, key
        self.width = self.height = 0

    def draw(self):
        self.canv.bookmarkPage(self.key)
        self.canv.addOutlineEntry(self.title, self.key, level=0, closed=False)


def _section(b: _Builder, story: list, title: str) -> None:
    bar = Table(
        [["", b.p(title, "Section")]],
        colWidths=[0.14 * cm, None],
        style=TableStyle([
            ("FONTNAME", (0, 0), (-1, -1), b.font),
            ("BACKGROUND", (0, 0), (0, 0), AMARILLO),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (0, 0), 0),
            ("RIGHTPADDING", (0, 0), (0, 0), 0),
            ("LEFTPADDING", (1, 0), (1, 0), 8),
            ("TOPPADDING", (0, 0), (-1, -1), 1),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 1),
        ]),
    )
    # Un título nunca se queda solo al final de una página.
    story.extend([CondPageBreak(3.2 * cm), Spacer(1, 10), _Bookmark(title, f"s{len(story)}"), bar, Spacer(1, 10)])


def _card(story: list, rows: list, bg=FONDO, border=BORDE, lead: Optional[Flowable] = None) -> None:
    """Tarjeta con fondo y borde. Cada párrafo es una fila, de modo que
    una tarjeta larga pasa de página sin romperse ni desbordarse."""
    rows = [row for row in rows if row is not None]
    if not rows:
        if lead is not None:
            story.append(lead)
        return
    last = len(rows) - 1
    table = Table(
        [[row] for row in rows],
        colWidths=[PAGE_WIDTH],
        splitInRow=1,
        style=TableStyle([
            ("FONTNAME", (0, 0), (-1, -1), rows[0].style.fontName),
            ("BACKGROUND", (0, 0), (-1, -1), bg),
            ("BOX", (0, 0), (-1, -1), 0.75, border),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), CARD_PADDING),
            ("RIGHTPADDING", (0, 0), (-1, -1), CARD_PADDING),
            ("TOPPADDING", (0, 0), (-1, -1), 2),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ("TOPPADDING", (0, 0), (-1, 0), CARD_PADDING),
            ("BOTTOMPADDING", (0, last), (-1, last), CARD_PADDING),
        ]),
    )
    # La tarjeta va entera a la página siguiente si cabe (con su
    # subtítulo, si lo lleva); si es más alta que una página, se parte.
    story.extend([KeepTogether([lead, table] if lead is not None else [table]), Spacer(1, 8)])


def _today() -> str:
    """Fecha en la hora peninsular española."""
    try:
        from zoneinfo import ZoneInfo

        now = datetime.now(ZoneInfo("Europe/Madrid"))
    except Exception:
        now = datetime.now(timezone.utc)
    return now.strftime("%d/%m/%Y")


def _cover(b: _Builder, candidate_name: str) -> Table:
    left = [
        b.p("EVALÚATE · TEAMWORKZ", "CoverMeta"),
        Spacer(1, 4),
        b.p("Informe de empleabilidad", "CoverTitle"),
        b.p(candidate_name, "CoverName"),
        Spacer(1, 4),
        b.p(f"Generado el {_today()} · Informe automático, sin IA generativa", "CoverMeta"),
    ]
    # Sin nota global: la portada no promedia competencias distintas.
    right = [
        b.markup(f'<font size="14">{b.bold_text("Bandas de")}<br/>{b.bold_text("evidencia")}</font>', "CoverSide"),
        Spacer(1, 6),
        b.p("Por competencia, sin nota global", "CoverSide"),
    ]
    return Table(
        [[left, right]],
        colWidths=[12.5 * cm, 4.5 * cm],
        style=TableStyle([
            # ReportLab fija la fuente de cada celda aunque no la use: sin
            # esto quedaría una Helvetica sin incrustar en el PDF.
            ("FONTNAME", (0, 0), (-1, -1), b.font),
            ("BACKGROUND", (0, 0), (-1, -1), VIOLETA),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (0, 0), 16),
            ("RIGHTPADDING", (0, 0), (0, 0), 8),
            ("LEFTPADDING", (1, 0), (1, 0), 8),
            ("RIGHTPADDING", (1, 0), (1, 0), 16),
            ("TOPPADDING", (0, 0), (-1, -1), 18),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 18),
            ("LINEAFTER", (0, 0), (0, 0), 1, colors.Color(1, 1, 1, alpha=0.3)),
        ]),
    )


_PERSONAL_LABELS = {
    "Nombre": "Nombre", "Ubicacion": "Ubicación", "Email": "Correo",
    "Telefono": "Teléfono", "LinkedIn": "LinkedIn",
}


def _personal_table(b: _Builder, datos: Any) -> Optional[Table]:
    pairs = [(k, v) for k, v in datos.items() if v] if isinstance(datos, dict) else []
    if not pairs:
        return None
    rows = []
    for i in range(0, len(pairs), 2):
        row = [
            b.markup(
                f'<font size="7.5" color="{GRIS_HEX}">{b.bold_text(str(_PERSONAL_LABELS.get(k, k)).upper())}</font>'
                f"<br/>{b.text(v)}"
            )
            for k, v in pairs[i:i + 2]
        ]
        rows.append(row + [""] * (2 - len(row)))
    table = Table(
        rows,
        colWidths=[PAGE_WIDTH / 2] * 2,
        style=TableStyle([
            ("FONTNAME", (0, 0), (-1, -1), b.font),
            ("BACKGROUND", (0, 0), (-1, -1), FONDO),
            ("BOX", (0, 0), (-1, -1), 0.5, BORDE),
            ("INNERGRID", (0, 0), (-1, -1), 0.5, BORDE),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 10),
            ("RIGHTPADDING", (0, 0), (-1, -1), 10),
            ("TOPPADDING", (0, 0), (-1, -1), 8),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ]),
    )
    table.tag_kind = "list"
    return table


def _stars(value: Any) -> int:
    try:
        return max(0, min(5, int(float(value or 0))))
    except (TypeError, ValueError, OverflowError):
        return 0


_CV_ASPECTS = [("formato", "Formato"), ("claridad", "Claridad"), ("coherencia", "Coherencia"),
               ("info_clave", "Datos clave"), ("ortografia", "Ortografía")]


def _cv_scores_table(b: _Builder, valoraciones: Dict[str, Any]) -> Table:
    # La valoración va en texto («4 de 5»): se entiende sin ver el color
    # y la lee bien un lector de pantalla.
    header = [b.markup(f'<font color="#ffffff">{b.bold_text(label)}</font>', "Center") for _, label in _CV_ASPECTS]
    values = [
        b.markup(f'<font size="11">{b.bold_text(f"{_stars(valoraciones.get(key))} de 5")}</font>', "Center")
        for key, _ in _CV_ASPECTS
    ]
    table = Table(
        [header, values],
        colWidths=[PAGE_WIDTH / 5] * 5,
        style=TableStyle([
            ("FONTNAME", (0, 0), (-1, -1), b.font),
            ("BACKGROUND", (0, 0), (-1, 0), VIOLETA),
            ("BACKGROUND", (0, 1), (-1, 1), FONDO),
            ("BOX", (0, 0), (-1, -1), 0.5, BORDE),
            ("INNERGRID", (0, 0), (-1, -1), 0.5, BORDE),
            ("ALIGN", (0, 0), (-1, -1), "CENTER"),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING", (0, 0), (-1, -1), 6),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ]),
    )
    table.tag_kind = "data"
    return table


def _footer(canvas, doc, font: str):
    with pagination_artifact(canvas):
        canvas.saveState()
        canvas.setStrokeColor(BORDE)
        canvas.setLineWidth(0.5)
        canvas.line(2 * cm, 1.5 * cm, A4[0] - 2 * cm, 1.5 * cm)
        canvas.setFont(font, 8)
        canvas.setFillColor(GRIS)
        canvas.drawString(2 * cm, 1.1 * cm, "EvalúaTE · Teamworkz")
        canvas.drawRightString(A4[0] - 2 * cm, 1.1 * cm, f"Página {doc.page}")
        canvas.restoreState()
    # Fondos y bordes del cuerpo: decoración. El texto se marca aparte.
    open_artifact(canvas)


def _dicts(value: Any) -> List[Dict[str, Any]]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _text_of(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ("" if value is None else str(value))


_RADAR_LEVELS = {"Evidencia inicial": 1, "Evidencia funcional": 2, "Evidencia sólida": 3}


def _radar(b: _Builder, competencies: List[Dict[str, Any]]) -> List[Any]:
    """Radar de tres niveles, sin números sobre 100, con su lista."""
    items = [(str(c.get("nombre") or ""), str(c.get("nivel") or "")) for c in competencies]
    items = [(name, band) for name, band in items if name and band in _RADAR_LEVELS]
    if len(items) < 3:
        return []
    size, radius = 250.0, 96.0
    center = size / 2

    def point(index: int, r: float):
        angle = math.pi / 2 - 2 * math.pi * index / len(items)
        return center + r * math.cos(angle), center + r * math.sin(angle)

    def outline(canvas, radii, fill=0):
        path = canvas.beginPath()
        for index, r in enumerate(radii):
            (path.moveTo if index == 0 else path.lineTo)(*point(index, r))
        path.close()
        canvas.drawPath(path, stroke=1, fill=fill)

    def paint(canvas):
        canvas.setStrokeColor(GRIS)
        canvas.setLineWidth(0.6)
        for level in (1, 2, 3):
            outline(canvas, [radius * level / 3] * len(items))
        for index in range(len(items)):
            canvas.line(center, center, *point(index, radius))
        reach = [radius * _RADAR_LEVELS[band] / 3 for _, band in items]
        canvas.setStrokeColor(VIOLETA)
        canvas.setLineWidth(2)
        canvas.setFillColor(VIOLETA)
        canvas.setFillAlpha(0.18)
        outline(canvas, reach, fill=1)
        canvas.setFillAlpha(1)
        for index, r in enumerate(reach):
            canvas.circle(*point(index, r), 3, stroke=0, fill=1)
        canvas.setFillColor(MARINO)
        canvas.setFont(b.font, 11)
        for index in range(len(items)):
            x, y = point(index, radius + 15)
            canvas.drawCentredString(x, y - 4, str(index + 1))

    lines = [f"{number}. {name}: {band}" for number, (name, band) in enumerate(items, 1)]
    alt = "Gráfico de radar de tus competencias. " + ". ".join(lines) + "."
    figure = TaggedFigure(size, size, paint, alt)
    figure.hAlign = "CENTER"
    return [
        KeepTogether([figure, b.p("El anillo pequeño es evidencia inicial, el mediano funcional y el grande sólida.", "Cell"),
                      *[b.p(line, "Cell") for line in lines]]),
        Spacer(1, 10),
    ]


def build_report_pdf(report: Dict[str, Any], candidate_name: str = "Persona candidata") -> bytes:
    # Informes ya guardados: solo bandas, sin «NN/100».
    report = apply_evidence_bands(dict(report or {}))
    candidate_name = " ".join(str(candidate_name or "").split())[:120] or "Persona candidata"
    b = _Builder(report, candidate_name)
    title = f"Informe de empleabilidad de {''.join(c for c in candidate_name if unicodedata.category(c)[0] != 'C')}"
    author, subject = "Teamworkz", "Informe de empleabilidad de EvalúaTE"
    buffer = BytesIO()
    doc = SimpleDocTemplate(
        buffer, pagesize=A4, topMargin=1.5 * cm, bottomMargin=2.2 * cm, leftMargin=2 * cm, rightMargin=2 * cm,
        title=title, author=author, subject=subject, creator="EvalúaTE", lang="es-ES",
        initialFontName=b.font,
    )
    story: list = [_cover(b, candidate_name), Spacer(1, 16)]

    personal = _personal_table(b, report.get("datos_personales"))
    if personal:
        story.extend([personal, Spacer(1, 12)])
    easy = _dicts(report.get("en_pocas_palabras"))
    if easy:
        _section(b, story, "En pocas palabras")
        for block in easy:
            story.append(b.p(block.get("titulo", ""), "SubSection", "H3"))
            story.extend(b.bullets(block.get("frases")))
    if _text_of(report.get("interpretacion_global")):
        story.append(b.p(report["interpretacion_global"]))
    if _text_of(report.get("resumen_ejecutivo")):
        _section(b, story, "Resumen")
        story.append(b.p(report["resumen_ejecutivo"]))

    # El CV es opcional: sin CV no hay apartado; si no se pudo leer, se dice.
    cv = report.get("analisis_cv")
    if isinstance(cv, dict) and cv:
        _section(b, story, "Análisis del CV")
        if _text_of(cv.get("resumen")):
            story.append(b.p(cv["resumen"]))
        without_text = bool(cv.get("sin_texto"))
        valoraciones = cv.get("valoraciones")
        if isinstance(valoraciones, dict) and valoraciones and not without_text:
            story.extend([Spacer(1, 4), _cv_scores_table(b, valoraciones), Spacer(1, 10)])
        blocks = (
            (("Cómo solucionarlo", "aspectos_mejorar"),) if without_text else (
                ("Experiencia", "experiencia"), ("Formación", "formacion"),
                ("Idiomas", "idiomas"), ("Herramientas y programas", "software"),
                ("Puntos fuertes", "puntos_fuertes"), ("Aspectos que mejorar", "aspectos_mejorar"),
            )
        )
        for label, key in blocks:
            items = b.bullets(cv.get(key))
            if items:
                story.append(b.p(label, "SubSection"))
                story.extend(items)
        if not without_text and cv.get("ats_compatibilidad") is not None:
            band = cv.get("ats_banda") or ats_band(cv.get("ats_compatibilidad"))
            story.append(b.markup(
                f"{b.bold_text('Lectura por filtros automáticos (ATS):')} {b.text(band)}", "SubSection", "P"))
        if _text_of(cv.get("ats_explicacion")):
            story.append(b.p(cv["ats_explicacion"]))

    groups = _dicts(report.get("perfil_competencias"))
    if groups:
        story.append(CondPageBreak(15 * cm))  # título y gráfico, en la misma página
        _section(b, story, "Perfil de competencias")
        story.extend(_radar(b, [comp for group in groups for comp in _dicts(group.get("competencias"))]))
        for group in groups:
            heading = b.p(group.get("categoria", ""), "SubSection")
            level = "H4" if _text_of(group.get("categoria")) else "H3"
            for comp in _dicts(group.get("competencias")):
                _card(story, [
                    b.markup(f"{b.bold_text(comp.get('nombre', ''))} · {b.text(comp.get('nivel', ''))}", role=level),
                    b.p(comp["explicacion"], "Cell") if _text_of(comp.get("explicacion")) else None,
                ], lead=heading)
                heading = None

    strengths = _dicts(report.get("fortalezas_principales"))
    if strengths:
        _section(b, story, "Fortalezas principales")
        for item in strengths:
            _card(story, [
                b.markup(b.bold_text(item.get("nombre", "")), role="H3"),
                b.p(item["explicacion_practica"], "Cell") if _text_of(item.get("explicacion_practica")) else None,
            ], bg=FONDO_VIOLETA, border=BORDE_VIOLETA)

    improvements = _dicts(report.get("areas_mejora"))
    if improvements:
        _section(b, story, "Áreas de mejora")
        for item in improvements:
            _card(story, [
                b.markup(b.bold_text(item.get("nombre", "")), role="H3"),
                b.p(item["porque_afecta"], "Cell") if _text_of(item.get("porque_afecta")) else None,
                b.markup(b.bold_text(item["como_mejorar"])) if _text_of(item.get("como_mejorar")) else None,
                *b.bullets(item.get("acciones_concretas")),
            ], bg=FONDO_AMARILLO, border=AMARILLO)

    results = _dicts(report.get("resultados_juegos"))
    if results:
        _section(b, story, "Resultados de las actividades")
        for item in results:
            _card(story, [b.markup(b.bold_text(item.get("juego", "")), role="H3")] + [
                b.markup(f"{b.bold_text(label)} {b.text(item[field])}")
                for label, field in (("Qué se observa.", "que_mide"), ("Qué significa.", "interpretacion"),
                                     ("Cómo contarlo en una entrevista.", "aplicacion_entrevista"))
                if _text_of(item.get(field))
            ])

    def _list_section(title: str, key: str) -> None:
        items = b.bullets(report.get(key))
        if items:
            _section(b, story, title)
            story.extend(items)

    _list_section("Entornos de trabajo que te encajan", "entornos_ideales")

    roles = _dicts(report.get("roles_recomendados"))
    if roles:
        _section(b, story, "Puestos recomendados")
        for role in roles:
            details = " · ".join(_text_of(role.get(k)) for k in ("nivel", "modalidad") if _text_of(role.get(k)))
            _card(story, [
                b.markup(b.bold_text(role.get("titulo", "")), role="H3"),
                b.p(details, "Meta") if details else None,
                b.p(role["por_que_encaja"], "Cell") if _text_of(role.get("por_que_encaja")) else None,
                b.markup(f"Demanda laboral: {b.bold_text(str(role['demanda_laboral']).lower())}")
                if _text_of(role.get("demanda_laboral")) else None,
            ])

    plan = report.get("plan_accion")
    if isinstance(plan, dict) and plan:
        _section(b, story, "Plan de acción")
        for label, key in (("Próximos 30 días", "dias_30"), ("Próximos 60 días", "dias_60"),
                           ("Próximos 90 días", "dias_90")):
            items = b.bullets(plan.get(key))
            if items:
                _card(story, [b.markup(f'<font color="{VIOLETA_HEX}">{b.bold_text(label)}</font>', role="H3")] + items,
                      bg=FONDO_VIOLETA, border=BORDE_VIOLETA)

    _list_section("Estrategia de búsqueda", "estrategia_busqueda")

    tools = _dicts(report.get("herramientas_recomendadas"))
    if tools:
        _section(b, story, "Herramientas recomendadas")
        for tool in tools:
            story.append(b.markup(
                f"{b.bold_text(tool.get('nombre', ''))}. {b.text(tool.get('para_que_sirve', ''))}", "Body"))

    _list_section("Recomendaciones para ti", "recomendaciones_personalizadas")

    resources = _dicts(report.get("recursos_adicionales"))
    if resources:
        _section(b, story, "Recursos")
        for resource in resources:
            story.append(b.markup(b.bold_text(resource.get("nombre", "")), "Cell", "H3"))
            if _text_of(resource.get("descripcion")):
                story.append(b.p(resource["descripcion"]))

    if _text_of(report.get("mensaje_final")):
        story.extend([CondPageBreak(5 * cm), Spacer(1, 10), _Bookmark("Mensaje final", "final")])
        _card(story, [b.p("Mensaje final", "FinalTitle"), b.p(report["mensaje_final"], "Final")],
              bg=VIOLETA, border=VIOLETA)

    tree = build_tree(story)

    def on_page(canvas, template):
        _footer(canvas, template, b.font)

    doc.build(story, onFirstPage=on_page, onLaterPages=on_page, canvasmaker=TaggedCanvas)
    return write_structure(buffer.getvalue(), tree, title, author, subject)


def safe_filename_part(name: Any) -> str:
    """Nombre apto para una cabecera HTTP: solo ASCII, sin comillas ni saltos."""
    plain = unicodedata.normalize("NFKD", str(name or "")).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^A-Za-z0-9_-]+", "_", plain).strip("_")[:60] or "informe"
