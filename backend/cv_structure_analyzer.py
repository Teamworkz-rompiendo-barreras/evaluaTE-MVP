# backend/cv_structure_analyzer.py
"""
Lectura del CV en PDF y valoración de su estructura con reglas fijas.

Extrae el texto con pypdf (Python puro) y valora cinco aspectos de 1 a
5: formato, claridad, coherencia de fechas, información clave y
ortografía. Solo afirma lo que puede comprobar: si el PDF no tiene
texto (escaneado o protegido) lo dice y no valora nada.
"""
from __future__ import annotations

import io
import re
import time
import unicodedata
from typing import Any, Dict, List, Optional

# Topes para que un PDF enorme o malicioso no agote la función.
MAX_PAGES = 15
MAX_TEXT_CHARS = 60_000
# Contenido descomprimido de una página y tiempo total de lectura. Un
# CV real ocupa unos pocos kB por página y se lee en décimas de segundo.
MAX_PAGE_CONTENT_BYTES = 2 * 1024 * 1024
MAX_EXTRACT_SECONDS = 15.0

# Encabezados de sección, sobre texto en minúsculas y sin acentos.
SECTION_PATTERNS = {
    "experience": r"experiencias?(?: laboral| profesional)?|trayectoria(?: laboral| profesional)?|historial laboral|(?:work |professional )?experience|empleos?",
    "education": r"educacion|formacion(?: academica| reglada| complementaria)?|estudios|education|titulacion(?:es)?",
    "profile": r"perfil(?: profesional| personal)?|sobre mi|resumen(?: profesional)?|profile|summary|objetivo(?: profesional)?|presentacion",
    "skills": r"habilidades|skills|competencias|aptitudes|conocimientos|informatica|herramientas",
    "languages": r"idiomas?|languages",
    "certs": r"certificaciones|certificados|certifications|cursos",
    "contact": r"datos de contacto|datos personales|contacto|contact",
    "other": r"otros datos|informacion adicional|aficiones|intereses|referencias|voluntariado|proyectos|publicaciones|logros|hobbies",
}
_SECTION_RES = {key: re.compile(rf"(?:{pat})\b") for key, pat in SECTION_PATTERNS.items()}
# Tras la palabra del encabezado, estas indican una frase («Formación a
# nuevos empleados», «Experiencia en ventas»), no un título de sección.
_PHRASE_WORDS = {"a", "al", "con", "como", "de", "del", "en", "para", "por", "sobre"}
CORE_SECTIONS = ("contact", "profile", "experience", "education", "languages", "skills")

_BULLET_CHARS = " \t•·▪●■►◦*–—-"
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
# Arrobas que se miran como mucho al buscar un correo.
_MAX_AT_SIGNS = 200
_PHONE_RE = re.compile(r"\+?\d[\d\s().-]{7,}\d")
_LINKEDIN_RE = re.compile(r"(?:https?://)?(?:www\.)?linkedin\.com/in/[A-Za-z0-9_\-/%]+", re.IGNORECASE)
_WORD_RE = re.compile(r"[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+")
_YEAR_RE = re.compile(r"(?<!\d)(?:19[5-9]\d|20[0-4]\d)(?!\d)")
_PRESENT_RE = re.compile(r"\b(?:actualidad|actualmente|presente|hoy|present|current|now)\b", re.IGNORECASE)

# Erratas frecuentes que sí se pueden afirmar con seguridad. Citarlas
# («'Exel' en vez de 'Excel'») ayuda más que un aviso genérico.
TYPO_FIXES = {
    "indesing": "InDesign", "ilustrator": "Illustrator",
    "fotoshop": "Photoshop", "photosop": "Photoshop", "power point": "PowerPoint",
    "exel": "Excel", "excell": "Excel", "wordpres": "WordPress",
    "javascrip": "JavaScript", "java script": "JavaScript",
    "curriculun": "currículum", "experencia": "experiencia", "esperiencia": "experiencia",
    "abilidades": "habilidades", "conosimientos": "conocimientos",
}


def _plain(text: str) -> str:
    """Minúsculas y sin acentos, para comparar."""
    nfkd = unicodedata.normalize("NFKD", (text or "").lower())
    return "".join(c for c in nfkd if not unicodedata.combining(c))


def _page_is_too_heavy(page) -> bool:
    """¿El contenido descomprimido de la página pasa del tope? Si no se puede medir, también."""
    try:
        contents = page.get_contents()
        return contents is not None and len(contents.get_data()) > MAX_PAGE_CONTENT_BYTES
    except Exception:
        return True


def extract_text(pdf_bytes: Optional[bytes]) -> str:
    """Texto del PDF, o cadena vacía si no se puede leer.

    Lee como mucho MAX_PAGES páginas, se salta las que pesan demasiado y
    no empieza otra cuando se agota el plazo: lo ya leído se conserva.
    NFKC deshace ligaduras («ﬁ» → «fi») que muchos PDF llevan dentro.
    """
    if not pdf_bytes:
        return ""
    parts: List[str] = []
    size = 0
    deadline = time.monotonic() + MAX_EXTRACT_SECONDS
    try:
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(pdf_bytes))
        for index, page in enumerate(reader.pages):
            if index >= MAX_PAGES or size >= MAX_TEXT_CHARS or time.monotonic() > deadline:
                break
            if _page_is_too_heavy(page):
                continue
            chunk = page.extract_text() or ""
            parts.append(chunk)
            size += len(chunk)
    except Exception:
        # Un PDF roto a mitad no anula las páginas que sí se leyeron.
        pass
    text = unicodedata.normalize("NFKC", "\n".join(parts))[:MAX_TEXT_CHARS]
    return text if text.strip() else ""


def section_key(line: str) -> Optional[str]:
    """Clave de sección si la línea entera es un encabezado; None si es contenido."""
    clean = (line or "").strip(_BULLET_CHARS + ":|").strip()
    if not clean or len(clean) > 45 or clean.endswith(".") or any(ch.isdigit() for ch in clean):
        return None
    words = clean.split()
    if len(words) > 5:
        return None
    normalized = _plain(clean)
    for key, pattern in _SECTION_RES.items():
        match = pattern.match(normalized)
        if not match:
            continue
        rest = normalized[match.end():].split()
        if clean.isupper():
            return key
        if len(words) <= 3 and not (rest and rest[0] in _PHRASE_WORDS):
            return key
    return None


def sections_from_text(text: str) -> Dict[str, List[str]]:
    """Líneas de cada sección detectada, sin su encabezado.

    Una sección llega hasta el siguiente encabezado; las líneas en
    blanco no la cortan. Si un encabezado se repite, cuenta el primero.
    """
    sections: Dict[str, List[str]] = {}
    current: Optional[List[str]] = None
    for raw in (text or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        key = section_key(line)
        if key:
            if key in sections:
                current = []  # repetido: su contenido no se mezcla
            else:
                current = sections.setdefault(key, [])
            continue
        if current is not None:
            current.append(line.strip(_BULLET_CHARS).strip())
    return {key: [ln for ln in lines if ln] for key, lines in sections.items()}


def detect_typos(text: str) -> List[str]:
    lower = (text or "").lower()
    found = []
    for wrong, right in TYPO_FIXES.items():
        if re.search(rf"\b{re.escape(wrong)}\b", lower):
            found.append(f"«{wrong}» en vez de «{right}»")
    return found[:3]


def find_linkedin(text: str) -> str:
    match = _LINKEDIN_RE.search(text or "")
    return match.group(0) if match else ""


def stars_from_score(score: float) -> int:
    """Convierte 0–100 en 1–5."""
    return 1 if score < 20 else 2 if score < 40 else 3 if score < 60 else 4 if score < 80 else 5


def _clamp(value: float) -> float:
    return max(0.0, min(100.0, round(value, 1)))


def _reading_units(text: str) -> List[str]:
    """Frases o viñetas tal como se leen.

    El PDF parte los párrafos en líneas: una línea que empieza en
    minúscula tras otra sin cierre de frase es su continuación.
    """
    units: List[str] = []
    buffer = ""
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        continues = bool(buffer) and line[:1].islower() and buffer[-1:] not in ".!?:;"
        if continues:
            buffer += " " + line
        else:
            if buffer:
                units.append(buffer)
            buffer = line.strip(_BULLET_CHARS)
    if buffer:
        units.append(buffer)
    sentences: List[str] = []
    for unit in units:
        sentences.extend(s for s in re.split(r"(?<=[.!?;])\s+", unit) if s.strip())
    return sentences


def _format_score(text: str, sections: Dict[str, List[str]]) -> float:
    headers = sum(1 for key in CORE_SECTIONS if key in sections)
    bullets = len(re.findall(r"(?m)^[ \t]*[-•·▪●■►◦*]", text))
    words = len(_WORD_RE.findall(text))
    density = words / max(1.0, len(text) / 2000.0)  # palabras por página aproximada
    header_score = min(100.0, headers * 20.0)
    bullet_score = min(100.0, bullets * 10.0)
    density_score = 100.0 - max(0.0, (density - 600.0) * 0.02)
    return _clamp(0.25 * 100 + 0.45 * header_score + 0.10 * bullet_score + 0.20 * density_score)


def _clarity_score(text: str) -> float:
    lengths = [len(_WORD_RE.findall(unit)) for unit in _reading_units(text)]
    lengths = [n for n in lengths if n]
    if not lengths:
        return 60.0
    average = sum(lengths) / len(lengths)
    long_ratio = sum(1 for n in lengths if n > 30) / len(lengths)
    return _clamp(100.0 - max(0.0, (average - 18.0) * 3.0) - 50.0 * long_ratio)


def _coherence(sections: Dict[str, List[str]]) -> Dict[str, Any]:
    """Orden de las fechas de la experiencia.

    Cada línea con años es un puesto: inicio (primer año) y fin (último
    año o «actualidad»). Es coherente si ningún puesto acaba antes de
    empezar y los inicios van siempre hacia atrás o siempre hacia
    delante. Sin fechas no se puede valorar el orden y se dice así.
    """
    if "experience" not in sections:
        return {"stars": 2, "reason": "sin_seccion"}
    entries = []
    for line in sections["experience"]:
        years = [int(y) for y in _YEAR_RE.findall(line)]
        if not years:
            continue
        end = 9999 if _PRESENT_RE.search(line) else years[-1]
        entries.append((years[0], end))
    if not entries:
        return {"stars": 2, "reason": "sin_fechas"}
    inverted = sum(1 for start, end in entries if end < start)
    starts = [start for start, _ in entries]
    rising = sum(1 for a, b in zip(starts, starts[1:]) if b > a)
    falling = sum(1 for a, b in zip(starts, starts[1:]) if b < a)
    violations = inverted + min(rising, falling)
    if not violations:
        return {"stars": 5 if len(entries) > 1 else 4, "reason": "ok"}
    ratio = violations / float(2 * len(entries) - 1)
    return {"stars": stars_from_score(max(20.0, 75.0 - 100.0 * ratio)), "reason": "saltos"}


def has_email(text: str) -> bool:
    """¿Hay un correo en el texto?

    El patrón solo se prueba alrededor de cada arroba: lanzado sobre
    todo el texto, una tira larga de letras sin arroba le cuesta un
    tiempo cuadrático. Un correo mide como mucho 64 caracteres antes de
    la arroba y 255 después.
    """
    position = text.find("@")
    for _ in range(_MAX_AT_SIGNS):
        if position < 0:
            return False
        if _EMAIL_RE.search(text, max(0, position - 64), position + 256):
            return True
        position = text.find("@", position + 1)
    return False


def _key_info_score(text: str, sections: Dict[str, List[str]], email_found: bool) -> float:
    has_phone = bool(_PHONE_RE.search(text))
    present = sum(1 for key in CORE_SECTIONS if key in sections or (key == "contact" and (email_found or has_phone)))
    return _clamp(90.0 * present / len(CORE_SECTIONS) + 5.0 * (email_found + has_phone))


def analyze_cv(pdf_bytes: Optional[bytes]) -> Dict[str, Any]:
    """Texto, secciones y valoraciones del CV.

    Si no hay texto extraíble devuelve `{"text": ""}` sin valoraciones:
    quien llama debe decirlo, no inventar un diagnóstico.
    """
    text = extract_text(pdf_bytes)
    if not text:
        return {"text": "", "sections": {}}
    sections = sections_from_text(text)
    typos = detect_typos(text)
    formato = _format_score(text, sections)
    email_found = has_email(text)
    info_clave = _key_info_score(text, sections, email_found)
    coherence = _coherence(sections)
    return {
        "text": text,
        "sections": sections,
        "typos": typos,
        "coherence_reason": coherence["reason"],
        "has_email": email_found,
        "scores": {"formato": formato, "info_clave": info_clave},
        "stars": {
            "formato": stars_from_score(formato),
            "claridad": stars_from_score(_clarity_score(text)),
            "coherencia": coherence["stars"],
            "info_clave": stars_from_score(info_clave),
            # Solo se comprueban erratas conocidas: sin ninguna, 4 y no 5.
            "ortografia": 4 if not typos else 3 if len(typos) == 1 else 2,
        },
    }
