#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""
deterministic_report.py

Generador de informes de empleabilidad SIN IA generativa: construye el mismo
contrato de datos que el pipeline de Gemini (ver `backend/new_report_schema.py`
-- Chunk1Base + Chunk2Competencias + Chunk3Accion) usando únicamente:

- Heurísticas deterministas sobre el CV (`backend/cv_structure_analyzer.py`:
  regex + puntuación por reglas, sin LLM).
- Los resultados estructurados de los minijuegos (`softSkills`).
- Las preferencias laborales indicadas por el candidato.

Es el motor usado cuando `ENABLE_AI_REPORT` está desactivado (por defecto) o
cuando el intento de IA falla, para garantizar que el informe SIEMPRE se
genera, al instante, sin depender de cuotas ni disponibilidad de terceros.
"""

from __future__ import annotations

import logging
import re
import unicodedata
from typing import Any, Dict, List

try:
    from backend.cv_structure_analyzer import (
        analyze_cv_structure_from_bytes,
        extract_contact_info,
        SECTION_PATTERNS,
    )
except ImportError:
    from cv_structure_analyzer import (
        analyze_cv_structure_from_bytes,
        extract_contact_info,
        SECTION_PATTERNS,
    )

_ANY_SECTION_HEADER_RE = re.compile(
    "|".join(f"(?:{pat})" for pat in SECTION_PATTERNS.values()), re.IGNORECASE
)

logger = logging.getLogger(__name__)

LANGUAGE_NAMES = {
    "español": "Español", "castellano": "Español",
    "inglés": "Inglés", "ingles": "Inglés",
    "francés": "Francés", "frances": "Francés",
    "alemán": "Alemán", "aleman": "Alemán",
    "portugués": "Portugués", "portugues": "Portugués",
    "italiano": "Italiano",
    "catalán": "Catalán", "catalan": "Catalán",
    "euskera": "Euskera", "gallego": "Gallego",
    "chino": "Chino", "mandarín": "Chino", "mandarin": "Chino",
    "árabe": "Árabe", "arabe": "Árabe",
}

LEVEL_PATTERN = re.compile(
    r"\b(nativ[oa]|c2|c1|b2|b1|a2|a1|fluid[oa]|avanzad[oa]|intermedi[oa]|básic[oa]|basic[oa]|alto|medio|bajo)\b",
    re.IGNORECASE,
)

TOOL_KEYWORDS = [
    "Excel", "Word", "PowerPoint", "Outlook", "Access", "Google Sheets", "Google Docs",
    "Photoshop", "Illustrator", "InDesign", "Premiere", "After Effects", "Figma", "Canva",
    "AutoCAD", "SolidWorks", "SAP", "Salesforce", "CRM", "WordPress", "Shopify",
    "Python", "Java", "JavaScript", "SQL", "HTML", "CSS", "React",
    "Power BI", "Tableau", "QuickBooks", "Contaplus", "Sage",
    "Zendesk", "HubSpot", "Mailchimp", "SEO", "Google Analytics", "Google Ads",
    "TPV", "PRL", "Manipulador de alimentos", "Carnet de conducir", "Carretilla elevadora",
]

# Erratas frecuentes en nombres de software/herramientas -- citarlas de forma
# textual y concreta ("'InDesing' por InDesign") aporta mucho más valor real
# que un aviso genérico de "cuida la ortografía", y es justo el tipo de
# hallazgo específico que hace que un informe se sienta escrito a medida.
TYPO_FIXES = {
    "indesing": "InDesign", "ilustrator": "Illustrator",
    "fotoshop": "Photoshop", "photosop": "Photoshop", "power point": "PowerPoint",
    "exel": "Excel", "excell": "Excel", "wordpres": "WordPress",
    "javascrip": "JavaScript", "java script": "JavaScript",
}


def _detect_typos(text: str) -> List[str]:
    if not text:
        return []
    lower = text.lower()
    found = []
    for wrong, right in TYPO_FIXES.items():
        if wrong == right.lower():
            continue
        if re.search(rf"\b{re.escape(wrong)}\b", lower):
            found.append(f"'{wrong.title()}' en vez de '{right}'")
    return found[:3]


WORK_MODE_TEXT = {
    "remoto": "entornos 100% remotos, con buena conexión a internet y autonomía para organizar el propio tiempo",
    "presencial": "entornos presenciales, con contacto directo con el equipo y rutinas estructuradas",
    "híbrido": "un esquema híbrido que combine trabajo presencial y remoto según la tarea",
    "hibrido": "un esquema híbrido que combine trabajo presencial y remoto según la tarea",
}

# Oficios/áreas que por su propia naturaleza requieren presencia física (trato
# directo con personas, manipulación de materiales/herramientas, uso de
# instalaciones concretas) -- si el candidato pide "remoto" para uno de estos,
# el informe debe señalar la incoherencia en vez de repetirla sin más. Lista
# no exhaustiva centrada en los sectores habituales de los candidatos de
# Teamworkz (no pretende cubrir cualquier profesión posible).
ON_SITE_ONLY_KEYWORDS = [
    "maquilla", "peluquer", "estetic", "manicur", "pedicur", "barber", "masaj",
    "fisioterap", "enfermer", "auxiliar de enfermer", "medicin", "odontolog",
    "farmac", "cocin", "camarer", "hosteler", "limpieza", "conductor",
    "conduccion", "transporte", "repart", "logistic", "almacen", "mozo de almacen",
    "construccion", "electricist", "fontaner", "mecanic", "jardiner",
    "seguridad", "vigilante", "dependient", "comercio", "cajer",
    "cuidado de personas", "cuidador", "geriatr", "peluqueria canina",
    "restauracion", "panader", "carnicer", "peix", "reposicion",
]


def _requires_on_site_presence(area: str) -> bool:
    a = area.lower()
    return any(kw in a for kw in ON_SITE_ONLY_KEYWORDS)


# Cuando el oficio elegido no es compatible con "remoto", un aviso genérico
# ("no es viable") aporta poco. Mucho más valioso es proponer 2 alternativas
# de pivote CONCRETAS y específicas del sector -- exactamente lo que hacía el
# informe de referencia generado con IA para "maquilladora" (Consultora de
# Belleza Virtual, Customer Experience en e-commerce de belleza...). Se
# agrupan los ON_SITE_ONLY_KEYWORDS en familias de sector con su propio set
# de roles remotos y herramientas relevantes.
PIVOT_FAMILIES: List[Dict[str, Any]] = [
    {
        "match": ["maquilla", "peluquer", "estetic", "manicur", "pedicur", "barber", "masaj", "peluqueria canina"],
        "roles": [
            ("Consultor/a de Belleza y Estética Virtual (Beauty Advisor Online)",
             "combinando su empatía y su experiencia de trato directo con clientes para asesorar sobre productos y rutinas de belleza a distancia, en vez de aplicar el servicio de forma física."),
            ("Customer Experience Specialist en E-Commerce de Cosmética/Estética",
             "capitalizando su experiencia de atención al público para optimizar el soporte técnico y comercial de una tienda online del sector."),
        ],
        "tools": [
            ("Perfect Corp / YouCam (realidad aumentada)", "Plataforma de probadores virtuales de maquillaje y cosmética para asesorar a clientes sobre tonos y acabados a distancia."),
            ("Zendesk / Freshdesk", "Software de atención al cliente omnicanal, habitual en e-commerce de belleza y cosmética."),
        ],
    },
    {
        "match": ["fisioterap", "enfermer", "auxiliar de enfermer", "medicin", "odontolog", "farmac",
                  "cuidado de personas", "cuidador", "geriatr"],
        "roles": [
            ("Teleoperador/a de Asesoramiento en Salud y Bienestar",
             "aprovechando sus conocimientos del sector sanitario/asistencial para orientar a pacientes o familias por teléfono o chat, sin ejecutar el cuidado físico directo."),
            ("Gestor/a de Citas y Atención al Paciente (Centro Sanitario)",
             "aplicando su conocimiento del sector para coordinar agendas, resolver dudas y dar soporte administrativo a pacientes de forma remota."),
        ],
        "tools": [
            ("Doctoralia / software de gestión de citas médicas", "Herramienta habitual para coordinar agendas y comunicación con pacientes en remoto."),
            ("Zendesk / Freshdesk", "Software de atención al cliente para resolver dudas de pacientes o familiares por chat, email o teléfono."),
        ],
    },
    {
        "match": ["cocin", "camarer", "hosteler", "panader", "carnicer", "peix", "restauracion"],
        "roles": [
            ("Gestor/a de Reservas y Atención al Cliente Online (Hostelería)",
             "aplicando su experiencia de trato directo con clientes a la gestión de reservas, reseñas y atención por redes/chat de un negocio de hostelería."),
            ("Community Manager / Gestor/a de Pedidos Online para Restauración",
             "aprovechando el conocimiento real del sector para gestionar redes sociales, pedidos a domicilio y reputación online de un negocio de hostelería."),
        ],
        "tools": [
            ("TheFork / Zenchef / Glovo-Uber Eats (panel de gestión)", "Plataformas de gestión de reservas y pedidos online habituales en hostelería."),
            ("Instagram/Facebook Business Suite", "Gestión de redes sociales y atención al cliente online para negocios de restauración."),
        ],
    },
    {
        "match": ["limpieza"],
        "roles": [
            ("Coordinador/a de Equipos de Limpieza (gestión remota de turnos)",
             "aplicando su conocimiento real del oficio para planificar turnos, controlar incidencias y coordinar equipos desde una oficina o en remoto, sin ejecutar el servicio de forma directa."),
            ("Atención al Cliente en Empresa de Servicios de Limpieza",
             "resolviendo incidencias, presupuestos y reclamaciones de clientes por teléfono o chat, apoyándote en el conocimiento directo del servicio."),
        ],
        "tools": [
            ("Software de gestión de turnos (When I Work, Deputy)", "Herramientas para planificar y coordinar equipos de limpieza a distancia."),
            ("Zendesk / Freshdesk", "Software de atención al cliente para gestionar incidencias y reclamaciones del servicio."),
        ],
    },
    {
        "match": ["conductor", "conduccion", "transporte", "repart", "logistic", "almacen",
                  "mozo de almacen", "reposicion"],
        "roles": [
            ("Coordinador/a de Operaciones y Atención al Cliente en Logística",
             "aplicando su conocimiento real de la operativa de almacén/reparto para coordinar rutas, incidencias y comunicación con clientes desde una posición de gestión, no de ejecución física."),
            ("Gestor/a de Inventario y Soporte de E-Commerce",
             "aprovechando la experiencia práctica en almacén para dar soporte remoto a la gestión de stock, pedidos e incidencias de una tienda online."),
        ],
        "tools": [
            ("SAP / Odoo (gestión de inventario)", "Software de gestión logística y de stock habitual en empresas con operativa de almacén."),
            ("Zendesk / Freshdesk", "Software de atención al cliente para gestionar incidencias de pedidos y envíos."),
        ],
    },
    {
        "match": ["construccion", "electricist", "fontaner", "mecanic", "jardiner"],
        "roles": [
            ("Asesor/a Técnico de Atención al Cliente (sector reformas/instalaciones)",
             "aplicando el conocimiento técnico del oficio para atender presupuestos, dudas técnicas e incidencias de clientes por teléfono o chat."),
            ("Gestor/a de Presupuestos y Seguimiento de Obra Online",
             "aprovechando la experiencia práctica en el oficio para elaborar y hacer seguimiento remoto de presupuestos y pedidos de material."),
        ],
        "tools": [
            ("Software de presupuestos (Cype, Presto)", "Herramientas habituales para elaborar y gestionar presupuestos de obra o instalaciones a distancia."),
            ("WhatsApp Business / Zendesk", "Canales de atención al cliente para resolver dudas técnicas o de seguimiento de obra en remoto."),
        ],
    },
    {
        "match": ["seguridad", "vigilante", "dependient", "comercio", "cajer"],
        "roles": [
            ("Teleoperador/a de Atención al Cliente y Ventas",
             "trasladando la experiencia de trato directo con el público en tienda a un canal de atención telefónica, chat o email."),
            ("Gestor/a de Tienda Online (E-Commerce)",
             "aplicando el conocimiento del punto de venta físico a la gestión de un catálogo, pedidos y atención al cliente de una tienda online."),
        ],
        "tools": [
            ("Shopify / WooCommerce", "Plataformas de tienda online donde aplicar la experiencia de venta y atención al cliente presencial."),
            ("Zendesk / Freshdesk", "Software de atención al cliente omnicanal para resolver consultas y reclamaciones a distancia."),
        ],
    },
]


def _pivot_family(area: str) -> Dict[str, Any]:
    a = area.lower()
    for family in PIVOT_FAMILIES:
        if any(kw in a for kw in family["match"]):
            return family
    # Familia genérica de respaldo si el área choca con ON_SITE_ONLY_KEYWORDS
    # pero no encaja en ninguna familia concreta (lista no exhaustiva).
    return {
        "roles": [
            ("Teleoperador/a de Atención al Cliente",
             "trasladando la experiencia práctica del oficio a un canal de atención telefónica, chat o email, sin necesitar presencia física."),
            ("Gestor/a Administrativo/a Online",
             "aplicando el conocimiento del sector a tareas de gestión, seguimiento y coordinación que sí pueden realizarse en remoto."),
        ],
        "tools": [
            ("Zendesk / Freshdesk", "Software de atención al cliente omnicanal, útil en la mayoría de pivotes hacia el trabajo remoto."),
            ("LinkedIn", "Visibilidad profesional y acceso a ofertas remotas relacionadas con el sector de origen."),
        ],
    }


def _normalize_key(text: str) -> str:
    """minúsculas + sin acentos, para casar nombres de habilidad/área contra
    los diccionarios de contenido aunque vengan con capitalización distinta
    (los minijuegos no son consistentes: 'Pensamiento Analítico' vs
    'Pensamiento analítico')."""
    nfkd = unicodedata.normalize("NFKD", text.strip().lower())
    return "".join(c for c in nfkd if not unicodedata.combining(c))


# ---------------------------------------------------------------------------
# Banco de contenido para las 10 competencias fijas que evalúan los minijuegos
# (backend/../nuevo-frontend/src/data/games.ts: softSkill de cada juego). Al
# ser un conjunto cerrado y conocido, se puede escribir contenido específico
# y de calidad "consultora" para cada una en vez de una plantilla genérica --
# esto es lo que de verdad separa un informe con valor real de uno que "solo
# rellena campos" (feedback real de una usuaria de prueba, Ester/Teamworkz).
# Si algún día se añade un minijuego nuevo con un nombre no listado aquí, el
# código cae a una plantilla genérica (ver _generic_competency_content) en
# vez de fallar.
# ---------------------------------------------------------------------------
COMPETENCY_CONTENT: Dict[str, Dict[str, Any]] = {
    "toma de decisiones": {'que_mide': 'Elegir una acción entre alternativas teniendo en cuenta plazo, consecuencias e '
                 'información disponible, comunicar la elección a quien afecta y revisarla si aparece '
                 'información nueva.',
     'alto': {'explicacion': 'Evidencia sólida: en las escenas se observan estrategias claras para '
                             'decidir con plazo y consecuencias a la vista: ordenar por fecha de '
                             'entrega, proteger el envío urgente, negociar una hora concreta y '
                             'comunicar el cambio de prioridad por escrito. Ayuda mantener esos '
                             'canales en el puesto: plazos explícitos, autoridad clara para decidir lo '
                             'reversible y confirmación escrita de los cambios.',
              'entrevista': 'Puede citar una decisión laboral reciente explicando el plazo, las '
                            'alternativas y cómo comunicó la elección a quien afectaba.',
              'fortaleza': 'aporta decisiones trazables: plazo, alternativa elegida y comunicación a '
                           'quien afecta.'},
     'medio': {'explicacion': 'Evidencia funcional: en las escenas aparecen estrategias útiles para '
                              'decidir, aunque no siempre se comprueba el plazo o se comunica la '
                              'elección a quien afecta. Ayudan una lista de prioridades visible, '
                              'plazos por escrito y acordar qué decisiones se pueden tomar sin esperar '
                              'validación.',
               'entrevista': 'Puede explicar cómo ordena dos tareas con plazos distintos y cómo '
                             'confirma el orden con su responsable.'},
     'bajo': {'explicacion': 'Evidencia inicial: en las escenas se observan pocas estrategias todavía '
                             'para elegir entre alternativas con plazo y consecuencias. No describe a '
                             'la persona: describe estas respuestas. Ayudan prioridades explícitas por '
                             'escrito, ejemplos de decisiones frecuentes ya resueltas y una persona de '
                             'referencia para confirmar el orden cuando dos plazos compiten.',
              'entrevista': 'Puede mostrar qué apoyo usa para decidir: lista de prioridades, '
                            'confirmación escrita o persona de referencia.',
              'porque_afecta': 'sin prioridades explícitas, dos plazos que compiten pueden dejar la '
                               'tarea urgente sin hacer; con el orden confirmado por escrito, la '
                               'decisión se sostiene.',
              'acciones': ['Acordar una lista de prioridades visible y cómo se confirma un cambio de '
                           'orden (por escrito).',
                           'Preparar ejemplos de decisiones frecuentes del puesto con la alternativa '
                           'elegida y su consecuencia.',
                           'Definir qué decisiones reversibles se pueden tomar sin esperar validación '
                           'y cuáles se consultan.']}},
    "pensamiento analitico": {'que_mide': 'Separar un problema en partes, comparar datos con un criterio explícito, detectar '
                 'discrepancias y reconocer la información que falta.',
     'alto': {'explicacion': 'Evidencia sólida: en las escenas se observan estrategias claras de '
                             'análisis: comparar datos con la regla esperada, agrupar por el criterio '
                             'que pide la decisión, detectar una instrucción ambigua y no afirmar una '
                             'causa con un solo dato. Esas estrategias sirven en inventario, control '
                             'de calidad y revisión de procesos.',
              'entrevista': 'Puede describir una discrepancia que detectó comparando dos fuentes y '
                            'cómo la documentó.',
              'fortaleza': 'aporta análisis comprobable: datos comparados, criterio explícito y '
                           'discrepancias documentadas.'},
     'medio': {'explicacion': 'Evidencia funcional: en las escenas aparecen estrategias de análisis '
                              'útiles, aunque a veces falta relacionar los datos entre sí o confirmar '
                              'el criterio antes de aplicar. Ayudan ejemplos completados, el criterio '
                              'de agrupación por escrito y tiempo para recontar o verificar antes de '
                              'informar.',
               'entrevista': 'Puede explicar un caso en el que agrupó datos por un criterio y qué '
                             'decisión salió de ahí.'},
     'bajo': {'explicacion': 'Evidencia inicial: en las escenas se observan pocas estrategias todavía '
                             'para descomponer un problema y comparar datos. No describe a la persona: '
                             'describe estas respuestas. Ayudan plantillas con el criterio ya '
                             'definido, un ejemplo resuelto del mismo tipo de tarea y poder pedir '
                             'aclaración por escrito sin penalización.',
              'entrevista': 'Puede mostrar la plantilla o el ejemplo que usa para analizar datos paso '
                            'a paso.',
              'porque_afecta': 'sin criterio explícito, agrupar o informar datos puede ocultar la '
                               'causa de una discrepancia; con plantilla y ejemplo, el análisis es '
                               'revisable.',
              'acciones': ['Usar plantillas con el criterio de agrupación ya definido y un ejemplo '
                           'completado.',
                           'Anotar siempre los dos datos comparados y la diferencia antes de concluir.',
                           'Pedir por escrito la definición cuando una instrucción usa términos como '
                           '«importante» sin criterio.']}},
    "creatividad": {'que_mide': 'Generar o adaptar una alternativa útil cuando la forma habitual no funciona o puede '
                 'mejorarse, respetando tiempo, coste, seguridad y accesibilidad.',
     'alto': {'explicacion': 'Evidencia sólida: en las escenas se observan estrategias claras para '
                             'generar alternativas útiles dentro de las restricciones: adaptar el '
                             'material disponible, proponer por escrito con un ejemplo para probar y '
                             'comprobar la mejora con una medida. La novedad se combina con '
                             'viabilidad, coste y accesibilidad.',
              'entrevista': 'Puede mostrar una adaptación propia que resolvió una falta de material o '
                            'un proceso lento, y cómo comprobó que funcionaba.',
              'fortaleza': 'aporta alternativas viables dentro de las restricciones reales del puesto, '
                           'no solo ideas nuevas.'},
     'medio': {'explicacion': 'Evidencia funcional: en las escenas aparecen alternativas útiles, '
                              'aunque no siempre se comprueban o se ajustan a todas las restricciones '
                              'de la situación. Ayudan poder proponer por escrito o en un tablero '
                              'asíncrono, conocer el presupuesto y el margen de prueba antes de '
                              'generar opciones.',
               'entrevista': 'Puede explicar una mejora pequeña que propuso y qué restricción tuvo en '
                             'cuenta (tiempo, coste o seguridad).'},
     'bajo': {'explicacion': 'Evidencia inicial: en las escenas se observan pocas estrategias todavía '
                             'para buscar una alternativa cuando la forma habitual no funciona. No '
                             'describe a la persona: describe estas respuestas. Ayudan ejemplos de '
                             'adaptaciones ya usadas en el equipo, pruebas pequeñas reversibles y '
                             'dejar claro qué restricciones son fijas y cuáles se pueden mover.',
              'entrevista': 'Puede citar una solución conocida que adaptó a una situación distinta.',
              'porque_afecta': 'cuando falta material o la rutina falla, sin alternativa viable la '
                               'tarea se detiene; con ejemplos del equipo y pruebas reversibles, hay '
                               'una vía segura para probar.',
              'acciones': ['Recoger ejemplos de adaptaciones ya usadas en el equipo como repertorio '
                           'inicial.',
                           'Proponer pruebas pequeñas y reversibles, con una medida sencilla de si '
                           'funcionan.',
                           'Confirmar antes de proponer: presupuesto, plazo y qué restricciones son '
                           'fijas.']}},
    "influencia social": {'que_mide': 'Presentar una propuesta comprensible, tener en cuenta la necesidad u objeción de la '
                 'otra persona y acordar un siguiente paso, en persona, por escrito o con una prueba '
                 'pequeña.',
     'alto': {'explicacion': 'Evidencia sólida: en las escenas se observan estrategias claras para '
                             'proponer y acordar: responder a la objeción con datos, ofrecer una '
                             'prueba limitada, explicar un cambio por escrito con ejemplo y pedir '
                             'ayuda con tiempo, plazo y salida. Esas estrategias funcionan también sin '
                             'hablar en público.',
              'entrevista': 'Puede describir una propuesta que sacó adelante respondiendo a una '
                            'objeción con datos o con una prueba pequeña.',
              'fortaleza': 'aporta propuestas que se pueden acordar: objeción recogida, datos y '
                           'siguiente paso concreto.'},
     'medio': {'explicacion': 'Evidencia funcional: en las escenas aparecen propuestas comprensibles, '
                              'aunque no siempre se recoge la objeción de la otra persona o se cierra '
                              'un siguiente paso concreto. Ayudan canales escritos, pruebas pequeñas '
                              'con criterio de revisión y acordar de antemano cómo se resuelven los '
                              'desacuerdos de reparto.',
               'entrevista': 'Puede explicar cómo presenta un cambio por escrito para que llegue '
                             'también a otros turnos.'},
     'bajo': {'explicacion': 'Evidencia inicial: en las escenas se observan pocas estrategias todavía '
                             'para presentar una propuesta y acordar un siguiente paso. No describe a '
                             'la persona: describe estas respuestas. Ayudan guiones breves para '
                             'peticiones frecuentes, poder proponer por escrito y una persona de '
                             'referencia cuando un desacuerdo no se cierra entre las partes.',
              'entrevista': 'Puede mostrar un guion breve que usa para pedir ayuda o proponer un '
                            'cambio.',
              'porque_afecta': 'sin siguiente paso acordado, una buena propuesta puede quedarse sin '
                               'aplicar; con prueba limitada y criterio de revisión, el acuerdo es '
                               'comprobable.',
              'acciones': ['Preparar guiones breves para peticiones frecuentes: tiempo, plazo y salida '
                           'si no se puede.',
                           'Responder a la objeción principal con un dato y una prueba limitada en el '
                           'tiempo.',
                           'Cerrar cada propuesta con un siguiente paso, una persona responsable y una '
                           'fecha de revisión.']}},
    "curiosidad y aprendizaje": {'que_mide': 'Identificar algo que no se sabe, buscar información o practicar de forma accesible y '
                 'aplicar o registrar lo aprendido.',
     'alto': {'explicacion': 'Evidencia sólida: en las escenas se observan estrategias claras de '
                             'aprendizaje en el puesto: elegir formación según la tarea real, '
                             'practicar en un entorno seguro anotando dudas, preguntar por el canal '
                             'que funciona y probar mejoras en pequeño registrando el resultado.',
              'entrevista': 'Puede citar algo que aprendió hace poco para su trabajo y cómo lo '
                            'practicó antes de aplicarlo.',
              'fortaleza': 'aporta aprendizaje aplicado al puesto: práctica segura, dudas concretas y '
                           'registro de lo aprendido.'},
     'medio': {'explicacion': 'Evidencia funcional: en las escenas aparecen estrategias de aprendizaje '
                              'útiles, aunque a veces falta la práctica segura o registrar lo '
                              'aprendido para aplicarlo después. Ayudan manuales en texto, vídeos '
                              'subtitulados, pedidos o casos de prueba y tiempo protegido para '
                              'formarse dentro del horario.',
               'entrevista': 'Puede explicar cómo aprende una herramienta nueva: fuente, práctica y a '
                             'quién pregunta las dudas.'},
     'bajo': {'explicacion': 'Evidencia inicial: en las escenas se observan pocas estrategias todavía '
                             'para buscar información o practicar algo nuevo en el puesto. No describe '
                             'a la persona: describe estas respuestas. Ayudan una ruta de aprendizaje '
                             'escrita paso a paso, práctica sin riesgo antes de la tarea real y poder '
                             'preguntar dudas concretas por correo o chat.',
              'entrevista': 'Puede mostrar la ruta de aprendizaje que sigue cuando empieza una '
                            'herramienta nueva.',
              'porque_afecta': 'aprender directamente sobre la tarea real puede convertir los primeros '
                               'errores en errores de cliente; con práctica segura y dudas anotadas, '
                               'el aprendizaje no pone en riesgo la entrega.',
              'acciones': ['Acordar una ruta escrita para herramientas nuevas: manual, práctica de '
                           'prueba, dudas, tarea real.',
                           'Anotar las dudas concretas durante la práctica y preguntarlas juntas por '
                           'el canal acordado.',
                           'Elegir formación según la tarea real y el tiempo disponible, revisando el '
                           'programa antes de apuntarse.']}},
    "resiliencia y flexibilidad": {
        "que_mide": "Recuperar una vía de trabajo viable tras un cambio, un error o más carga: pedir la información que falta, ordenar, avisar y renegociar prioridades.",
        "alto": {
            "explicacion": "Evidencia sólida: en las escenas se observan estrategias claras para recuperar una vía de trabajo viable tras un cambio, un error o más carga: pedir la información que falta, ordenar por plazo, avisar y renegociar prioridades. Ayuda mantener esos canales disponibles en el puesto: cambios avisados por escrito, prioridades explícitas y margen para reorganizar la tarea.",
            "entrevista": "Puede citar un cambio significativo (de sector, de modalidad de trabajo, de equipo) al que se adaptó con éxito.",
            "fortaleza": "aporta estabilidad operativa justo en los momentos en que un equipo más lo necesita: durante el cambio.",
        },
        "medio": {
            "explicacion": "Evidencia funcional: en las escenas aparecen estrategias útiles ante cambios, errores o más carga, aunque no en todas las situaciones: a veces se actúa sin pedir la información que falta o sin avisar. Ayudan los cambios avisados por escrito, una prioridad explícita cuando todo urge y poder renegociar la carga antes de saturarse.",
            "entrevista": "Puede describir cómo gestionó un cambio de tarea o de prioridades sin que afectara a su rendimiento.",
        },
        "bajo": {
            "explicacion": "Evidencia inicial: en las escenas se observan pocas estrategias todavía para retomar el trabajo tras un cambio, un error o más carga. No describe a la persona: describe estas respuestas. Ayudan instrucciones por escrito, cambios avisados con margen, una lista de prioridades y una persona de referencia para consultar sin interrumpir.",
            "entrevista": "Puede mostrar qué estrategia concreta está usando para gestionar mejor el cambio o la incertidumbre.",
            "porque_afecta": "sin apoyos, los cambios frecuentes de prioridades o de carga pueden dejar tareas a medias; con aviso por escrito y prioridad explícita, el rendimiento se sostiene mejor.",
            "acciones": [
                "Acordar cómo se avisan los cambios (por escrito y con margen) y qué hacer cuando la carga supera lo previsto.",
                "Anticipar por escrito 2-3 escenarios de cambio posibles en el puesto objetivo y cómo se actuaría en cada uno.",
                "Tener una persona de referencia para consultar prioridades sin interrumpir, también por chat o correo.",
            ],
        },
    },
    "autoconciencia": {'que_mide': 'Reconocer el propio estado, capacidad o preferencia y anticipar su efecto en el '
                 'trabajo: identificar una señal o límite, elegir un ajuste y comunicar lo necesario '
                 'por un canal viable.',
     'alto': {'explicacion': 'Evidencia sólida: en las escenas se observan estrategias claras de '
                             'gestión del propio trabajo: detectar el atasco o la sobrecarga pronto, '
                             'poner un límite con criterio de cambio, comunicar lo necesario por el '
                             'canal viable y usar las preferencias que ayudan a concentrarse.',
              'entrevista': 'Puede describir cómo detecta que se está atascando o sobrecargando y qué '
                            'ajuste aplica.',
              'fortaleza': 'aporta gestión fiable de la propia carga: señales tempranas, ajustes y '
                           'comunicación a tiempo.'},
     'medio': {'explicacion': 'Evidencia funcional: en las escenas aparecen estrategias útiles para '
                              'reconocer límites y preferencias, aunque no siempre se ajusta la carga '
                              'o se comunica a tiempo. Ayudan pausas breves aceptadas avisando por '
                              'chat, poder responder por escrito y acordar cómo pedir ayuda específica '
                              'sin interrumpir.',
               'entrevista': 'Puede explicar qué tareas le ayudan a concentrarse y cómo lo comunica al '
                             'organizar turnos.'},
     'bajo': {'explicacion': 'Evidencia inicial: en las escenas se observan pocas estrategias todavía '
                             'para anticipar el efecto del propio estado o carga en el trabajo. No '
                             'describe a la persona: describe estas respuestas. Ayudan señales '
                             'acordadas de sobrecarga, un plan breve «si pasa esto, hago esto otro» y '
                             'ajustes del entorno (auriculares, sala tranquila, bloques de trabajo) '
                             'disponibles sin tener que justificarlos cada vez.',
              'entrevista': 'Puede mostrar un plan breve de ajuste: señal que reconoce y acción que '
                            'aplica.',
              'porque_afecta': 'sin ajuste temprano, la sobrecarga se nota cuando la entrega ya está '
                               'en riesgo; con señales acordadas y pausas avisadas, el trabajo se '
                               'retoma a tiempo.',
              'acciones': ['Escribir un plan «si… entonces…»: señal de sobrecarga y acción que reduce '
                           'la carga o aclara la tarea.',
                           'Acordar cómo avisar de una pausa breve y la hora de retomada, también por '
                           'chat.',
                           'Tener disponibles ajustes del entorno (auriculares, sala tranquila, '
                           'bloques) sin justificarlos cada vez.']}},
    "empatia": {
        "que_mide": "Comprensión y apoyo a otras personas en el trabajo: preguntar qué necesitan, ofrecer ayuda concreta o espacio, y reparar un problema sin culpar.",
        "alto": {
            "explicacion": "Evidencia sólida: en las escenas se observan estrategias claras de comprensión y apoyo en el trabajo: preguntar qué necesita la otra persona, ofrecer ayuda concreta o espacio, y reparar un problema sin culpar. Esas estrategias funcionan en atención a clientes y en equipo, también por canales escritos.",
            "entrevista": "Puede describir una situación de atención al público en la que su empatía convirtió una queja o problema en una experiencia positiva.",
            "fortaleza": "aporta estrategias de apoyo que funcionan con clientes y en equipo, también por canales escritos.",
        },
        "medio": {
            "explicacion": "Evidencia funcional: en las escenas aparecen estrategias de apoyo útiles, aunque no siempre se comprueba qué necesita la otra persona antes de actuar. Ayuda poder preguntar directamente (también por escrito) y ofrecer opciones concretas de ayuda o de espacio.",
            "entrevista": "Puede explicar cómo pregunta directamente qué necesita un cliente o una compañera, también por escrito, antes de actuar.",
        },
        "bajo": {
            "explicacion": "Evidencia inicial: en las escenas se observan pocas estrategias todavía para apoyar a otra persona en el trabajo. No describe a la persona: describe estas respuestas. Ayudan guiones breves para situaciones frecuentes, poder responder por escrito y tiempo para preparar la respuesta.",
            "entrevista": "Puede mostrar que está trabajando la escucha activa de forma consciente, con un ejemplo reciente de mejora.",
            "porque_afecta": "sin apoyos, atender a clientes o compañeras sin comprobar qué necesitan puede dejar el problema sin resolver; preguntar y ofrecer opciones lo evita.",
            "acciones": [
                "Practicar la escucha activa (repetir o parafrasear lo que dice el otro antes de responder) en conversaciones cotidianas.",
                "Preparar guiones breves para situaciones frecuentes (retraso, queja, error) con una pregunta de comprobación y dos opciones de ayuda.",
                "Pedir feedback directo a compañeros o clientes sobre cómo se sintieron atendidos, más allá de si el problema se resolvió.",
            ],
        },
    },
    "pensamiento critico": {'que_mide': 'Evaluar una afirmación o decisión según la calidad de la evidencia, los criterios '
                 'relevantes y el coste de equivocarse, decidiendo en proporción a la incertidumbre.',
     'alto': {'explicacion': 'Evidencia sólida: en las escenas se observan estrategias claras de '
                             'evaluación de evidencia: comparar fuentes y método, pedir los datos '
                             'originales, probar una afirmación en pequeño y no actuar sobre un rumor '
                             'sin aviso oficial. El esfuerzo de comprobación se ajusta al coste de '
                             'equivocarse.',
              'entrevista': 'Puede describir una afirmación que comprobó antes de actuar y qué fuente '
                            'usó.',
              'fortaleza': 'aporta comprobación proporcional al riesgo: fuente, método y coste de '
                           'equivocarse.'},
     'medio': {'explicacion': 'Evidencia funcional: en las escenas aparecen comprobaciones útiles, '
                              'aunque a veces se decide con un solo criterio o sin contrastar la '
                              'fuente. Ayudan criterios de decisión escritos (precio, plazo, calidad), '
                              'acceso a los datos originales y tiempo para una prueba pequeña antes de '
                              'cambios grandes.',
               'entrevista': 'Puede explicar cómo compara dos proveedores o dos informes antes de '
                             'recomendar uno.'},
     'bajo': {'explicacion': 'Evidencia inicial: en las escenas se observan pocas estrategias todavía '
                             'para distinguir hechos, interpretaciones y predicciones antes de actuar. '
                             'No describe a la persona: describe estas respuestas. Ayudan una lista '
                             'breve de comprobación (fuente, fecha, dato que falta), ejemplos de '
                             'afirmaciones sin apoyo y acordar qué decisiones exigen segunda fuente.',
              'entrevista': 'Puede mostrar la lista de comprobación que usa antes de dar por buena una '
                            'información.',
              'porque_afecta': 'actuar sobre una afirmación sin apoyo puede arrastrar el error a '
                               'clientes o compras; con fuente y dato que falta explícitos, la '
                               'decisión es revisable.',
              'acciones': ['Usar una lista breve antes de actuar: fuente, fecha, método y dato que '
                           'falta.',
                           'Acordar qué decisiones exigen segunda fuente y cuáles se pueden probar en '
                           'pequeño.',
                           'No difundir ni aplicar cambios sin aviso oficial; preguntar cuándo se '
                           'publicarán.']}},
    "liderazgo": {'que_mide': 'Coordinar un grupo pequeño hacia un objetivo compartido claro y viable: definir el '
                 'resultado, repartir responsabilidades, hacer seguimiento y abordar bloqueos o '
                 'conflictos.',
     'alto': {'explicacion': 'Evidencia sólida: en las escenas se observan estrategias claras de '
                             'coordinación: convertir una preocupación en datos de viabilidad, '
                             'repartir por experiencia confirmando la entrega, poner reglas escritas '
                             'ante un conflicto y decidir con criterio comunicado cuando el plazo '
                             'aprieta.',
              'entrevista': 'Puede describir una coordinación real: objetivo, reparto, seguimiento y '
                            'cómo resolvió un bloqueo.',
              'fortaleza': 'aporta coordinación visible: objetivo, responsabilidades, seguimiento y '
                           'bloqueos tratados.'},
     'medio': {'explicacion': 'Evidencia funcional: en las escenas aparecen estrategias de '
                              'coordinación útiles, aunque no siempre se define el resultado, se hace '
                              'seguimiento o se cierran los bloqueos. Ayudan objetivos y repartos por '
                              'escrito, una revisión intermedia acordada y un canal visible para '
                              'avisar de bloqueos.',
               'entrevista': 'Puede explicar cómo reparte tareas en un equipo pequeño y cómo comprueba '
                             'el avance.'},
     'bajo': {'explicacion': 'Evidencia inicial: en las escenas se observan pocas estrategias todavía '
                             'para coordinar un grupo pequeño hacia un objetivo. No describe a la '
                             'persona: describe estas respuestas. Ayudan una plantilla de coordinación '
                             '(objetivo, reparto, revisión, bloqueos), grupos pequeños al empezar y '
                             'respaldo de la persona responsable en las decisiones con plazo corto.',
              'entrevista': 'Puede mostrar la plantilla que usaría para coordinar una tarea con dos o '
                            'tres personas.',
              'porque_afecta': 'sin reparto ni seguimiento visibles, un bloqueo se descubre al llegar '
                               'el plazo; con revisión intermedia y canal de bloqueos, se corrige a '
                               'tiempo.',
              'acciones': ['Usar una plantilla de coordinación: objetivo, reparto por experiencia, '
                           'revisión intermedia y bloqueos.',
                           'Publicar reglas escritas para turnos o tareas disputadas, revisables con '
                           'datos.',
                           'Decidir con criterio comunicado cuando el plazo no permite consenso '
                           'total.']}},
}

# Categoría de cada competencia (mismo agrupamiento que usan los
# informes generados con IA: Cognitivas / Interpersonales-Sociales /
# Intrapersonales-Adaptativas), para que "Perfil de Competencias" se lea como
# un informe de consultoría real en vez de una lista plana.
SKILL_CATEGORY = {
    "toma de decisiones": "Competencias Cognitivas",
    "pensamiento analitico": "Competencias Cognitivas",
    "creatividad": "Competencias Cognitivas",
    "pensamiento critico": "Competencias Cognitivas",
    "influencia social": "Competencias Interpersonales y Sociales",
    "empatia": "Competencias Interpersonales y Sociales",
    "liderazgo": "Competencias Interpersonales y Sociales",
    "curiosidad y aprendizaje": "Competencias Intrapersonales y Adaptativas",
    "resiliencia y flexibilidad": "Competencias Intrapersonales y Adaptativas",
    "autoconciencia": "Competencias Intrapersonales y Adaptativas",
}

CATEGORY_ORDER = [
    "Competencias Cognitivas",
    "Competencias Interpersonales y Sociales",
    "Competencias Intrapersonales y Adaptativas",
    "Otras Competencias Evaluadas",
]


# Las 10 competencias se presentan solo con banda de evidencia
# (sólida 8-10, funcional 5-7, inicial 0-4 sobre 5 escenas de 0-2),
# nunca con un número sobre 100 en el informe. No hay índice global
# que promedie competencias distintas: el resumen del conjunto
# cuenta bandas. La compatibilidad ATS del CV también va en banda.
EVIDENCE_KEYS = set(COMPETENCY_CONTENT.keys())
EVIDENCE_BAND = {"alto": "Evidencia sólida", "medio": "Evidencia funcional", "bajo": "Evidencia inicial"}


def _is_evidence(nombre: str) -> bool:
    return _normalize_key(nombre) in EVIDENCE_KEYS


def _tier_key(score: int, key: str = "") -> str:
    # Banda de evidencia (score interno = evidencia 0-10 x 10):
    # sólida 8-10, funcional 5-7, inicial 0-4. Igual para las 10.
    if score >= 80:
        return "alto"
    if score >= 50:
        return "medio"
    return "bajo"


def _puntuacion_global_tier(score: int) -> str:
    """Clasificación interna de `puntuacion_global` (70/45). Ya NO se
    muestra ningún índice global en el informe (no se promedian
    competencias distintas); este umbral solo decide "Junior" vs
    "Mid-level" en los roles recomendados, de forma consistente."""
    if score >= 70:
        return "alto"
    if score >= 45:
        return "medio"
    return "bajo"


def _detect_languages(text: str) -> List[str]:
    if not text:
        return []
    found: Dict[str, str] = {}
    for alias, canon in LANGUAGE_NAMES.items():
        if canon in found:
            continue
        m = re.search(rf"\b{re.escape(alias)}\b", text, re.IGNORECASE)
        if not m:
            continue
        # El nivel suele ir DESPUÉS del idioma dentro del mismo fragmento
        # ("Inglés B2", "Francés básico") -- se acota al mismo trozo (hasta
        # la siguiente coma/salto de línea/punto) para no capturar el nivel
        # de un idioma distinto mencionado justo antes en la misma frase.
        tail = text[m.end(): m.end() + 40]
        stop = re.search(r"[,\n;.]", tail)
        forward_window = tail[: stop.start()] if stop else tail
        level_m = LEVEL_PATTERN.search(forward_window)
        found[canon] = f"{canon} ({level_m.group(0).capitalize()})" if level_m else canon
    return list(found.values())[:6]


def _detect_tools(text: str) -> List[str]:
    if not text:
        return []
    found = []
    for tool in TOOL_KEYWORDS:
        if re.search(rf"\b{re.escape(tool)}\b", text, re.IGNORECASE):
            found.append(tool)
    return found[:12]


def _lines_from_section(sections: Dict[str, Any], key: str, limit: int = 6) -> List[str]:
    block = sections.get(key)
    if not block:
        return []
    raw_lines = str(block).splitlines()
    # Descarta la primera línea si es solo el encabezado de la sección (p.ej. "EXPERIENCIA")
    if raw_lines and len(raw_lines[0].split()) <= 3:
        raw_lines = raw_lines[1:]

    lines: List[str] = []
    for ln in raw_lines:
        clean = ln.strip(" \t•-·")
        if len(clean) <= 3:
            continue
        # El bloque se extrae hasta el siguiente salto doble; si el PDF no
        # separa secciones con línea en blanco, cortar en cuanto aparezca
        # el encabezado de OTRA sección para no arrastrar su contenido.
        if _ANY_SECTION_HEADER_RE.match(clean):
            break
        lines.append(clean)
    return lines[:limit]


# Narrativa profesional por dimensión del CV, en vez de exponer directamente
# la evidencia heurística en crudo (p.ej. "ratio viñetas/frases: 1.00",
# "densidad ~40 palabras/página") -- esos números sirven para CALCULAR la
# puntuación, pero mostrárselos tal cual a la persona usuaria suena a
# depuración interna, no a un informe profesional. Solo el nivel "medio"
# necesita un matiz suave; alto/bajo son afirmaciones con más carácter.
CV_DIMENSION_NARRATIVE = {
    "formato": {
        "alto": "El documento presenta una estructura visual ordenada, con secciones bien diferenciadas y un uso adecuado de viñetas, lo que facilita una lectura rápida por parte de quien selecciona personal.",
        "medio": "La estructura del documento es funcional, aunque un uso más consistente de encabezados y viñetas ayudaría a que se lea de un vistazo.",
        "bajo": "El documento tiene una estructura poco diferenciada, con pocas secciones claramente encabezadas, lo que dificulta una lectura rápida en un primer filtro de candidaturas.",
    },
    "claridad": {
        "alto": "La redacción es clara y directa, con frases de longitud adecuada y buen uso de viñetas para transmitir la información de forma escaneable.",
        "medio": "La redacción es comprensible, aunque algunas frases podrían acortarse o fragmentarse más para facilitar una lectura rápida.",
        "bajo": "La redacción tiende a frases largas y poco fragmentadas, lo que puede dificultar una lectura rápida en un primer filtro de candidaturas.",
    },
    "coherencia": {
        "alto": "El orden cronológico de la experiencia es coherente y fácil de seguir de principio a fin.",
        "medio": "El orden cronológico de la experiencia es mayormente coherente, con algún salto puntual que convendría revisar.",
        "bajo": "El orden cronológico de la experiencia presenta saltos o inconsistencias que conviene revisar antes de enviar el CV a un proceso de selección.",
    },
    "info_clave": {
        "alto": "El documento cubre de forma completa la información clave esperada en un CV profesional: datos de contacto, experiencia y formación.",
        "medio": "El documento cubre la mayor parte de la información clave esperada, aunque algún dato (contacto, formación o idiomas) podría estar más completo.",
        "bajo": "Faltan datos clave esperados en un CV profesional (contacto completo, formación o idiomas), lo que puede penalizar el filtro inicial de un lector automático (ATS) o de una persona reclutadora.",
    },
    "ortografia": {
        "alto": "No se han detectado errores ortográficos relevantes en el documento.",
        "medio": "No se han detectado errores ortográficos graves, aunque conviene una última revisión antes de enviarlo.",
        "bajo": "Se han detectado posibles erratas o inconsistencias que conviene revisar antes de enviar el CV a un proceso de selección.",
    },
}

def _stars_tier(stars: int) -> str:
    if stars >= 4:
        return "alto"
    if stars == 3:
        return "medio"
    return "bajo"


def _build_analisis_cv(review: Dict[str, Any], text: str, sections: Dict[str, Any]) -> Dict[str, Any]:
    scores = review.get("scores", {}) or {}
    fmt = scores.get("format", {}) or {}
    cla = scores.get("clarity", {}) or {}
    coh = scores.get("coherence", {}) or {}
    key = scores.get("key_information", {}) or {}
    spe = scores.get("spelling", {}) or {}

    valoraciones = {
        "formato": int(fmt.get("stars", 3) or 3),
        "claridad": int(cla.get("stars", 3) or 3),
        "coherencia": int(coh.get("stars", 3) or 3),
        "info_clave": int(key.get("stars", 3) or 3),
        "ortografia": int(spe.get("stars", 3) or 3),
    }

    puntos_fuertes: List[str] = []
    aspectos_mejorar: List[str] = []
    for dim in ("formato", "claridad", "coherencia", "info_clave", "ortografia"):
        stars = valoraciones[dim]
        tier = _stars_tier(stars)
        narrativa = CV_DIMENSION_NARRATIVE[dim][tier]
        if tier == "alto":
            puntos_fuertes.append(narrativa)
        elif tier == "bajo":
            aspectos_mejorar.append(narrativa)

    typos = _detect_typos(text)
    if typos:
        aspectos_mejorar.append(
            "Se detectan erratas tipográficas en nombres de herramientas o software: " + "; ".join(typos) + "."
        )

    if not puntos_fuertes:
        puntos_fuertes.append(
            "El CV cubre la información básica esperada para un primer diagnóstico, sin destacar especialmente en ninguna dimensión concreta."
        )
    if not aspectos_mejorar:
        aspectos_mejorar.append(
            "No se han detectado carencias críticas en el análisis automático; aun así, una revisión manual siempre suma."
        )

    # El resumen es una síntesis de ALTO NIVEL, distinta de los bullets de
    # "Puntos fuertes"/"Aspectos a mejorar" que van justo debajo -- repetir
    # las mismas frases en ambos sitios (como hacía la version anterior) se
    # lee como un copia-pega, no como un informe redactado con cuidado.
    avg_stars = sum(valoraciones.values()) / len(valoraciones)
    n_altos = sum(1 for v in valoraciones.values() if v >= 4)
    n_bajos = sum(1 for v in valoraciones.values() if v <= 2)
    if avg_stars >= 4:
        resumen = (
            "El CV presenta, en conjunto, una calidad estructural sólida: cubre bien la mayoría de las dimensiones "
            "evaluadas (formato, claridad, coherencia, información clave y ortografía). El detalle y la evidencia "
            "de cada dimensión se desarrollan a continuación."
        )
    elif n_bajos >= 2:
        resumen = (
            "El CV presenta carencias estructurales relevantes en varias dimensiones a la vez, lo que puede "
            "penalizarlo tanto en un primer filtro automático como en la lectura de una persona reclutadora. "
            "Conviene priorizar su revisión antes de enviarlo a procesos de selección; el detalle se desarrolla "
            "a continuación."
        )
    elif n_altos and n_bajos:
        resumen = (
            "El CV combina puntos claramente sólidos con al menos una carencia relevante que conviene corregir "
            "antes de enviarlo a procesos de selección. El detalle y la evidencia de cada dimensión se desarrollan "
            "a continuación."
        )
    else:
        resumen = (
            "El CV tiene una calidad estructural correcta y homogénea en conjunto, sin puntos especialmente "
            "débiles ni especialmente destacados. El detalle de cada dimensión se desarrolla a continuación."
        )

    experiencia = _lines_from_section(sections, "experience") or [
        "No se detectó una sección de experiencia claramente encabezada en el documento."
    ]
    formacion = _lines_from_section(sections, "education") or [
        "No se detectó una sección de formación claramente encabezada en el documento."
    ]
    idiomas = _detect_languages(text) or ["No se especifican idiomas en el documento."]
    software = _detect_tools(text) or ["No se detectaron herramientas o software específicos mencionados textualmente."]

    ats_score = int(round((fmt.get("score", 60) or 60) * 0.4 + (key.get("score", 60) or 60) * 0.6))
    ats_score = max(0, min(100, ats_score))
    email_found = bool(re.search(r"[\w.+-]+@[\w-]+\.[A-Za-z]{2,}", text or ""))
    if ats_score >= 75:
        ats_explicacion = (
            "El documento está razonablemente bien preparado para superar un primer filtro automático (ATS): "
            "cubre las secciones y los datos de contacto esperados, con un formato que no debería generar "
            "problemas de lectura para este tipo de sistemas."
        )
    elif ats_score >= 50:
        contacto_txt = "el contacto es detectable" if email_found else "no se detecta con claridad un email de contacto"
        ats_explicacion = (
            f"El documento tiene una compatibilidad razonable con lectores automáticos (ATS): {contacto_txt}, "
            "aunque podría beneficiarse de reforzar las secciones menos cubiertas para mejorar el filtro inicial."
        )
    else:
        ats_explicacion = (
            "El documento tiene una compatibilidad baja con lectores automáticos (ATS): "
            + ("faltan datos de contacto claramente detectables y " if not email_found else "")
            + "la cobertura de secciones clave es limitada, lo que puede hacer que quede fuera de un primer filtro "
            "automático antes de que lo revise una persona."
        )

    return {
        "resumen": resumen,
        "experiencia": experiencia,
        "formacion": formacion,
        "idiomas": idiomas,
        "software": software,
        "valoraciones": valoraciones,
        "puntos_fuertes": puntos_fuertes,
        "aspectos_mejorar": aspectos_mejorar,
        "ats_compatibilidad": ats_score,
        "ats_explicacion": ats_explicacion,
    }


def _generic_competency_content(nombre: str, tier: str) -> Dict[str, Any]:
    """Respaldo para una habilidad que no está en COMPETENCY_CONTENT (p.ej. un
    minijuego nuevo que aún no se ha documentado aquí)."""
    low = nombre.lower()
    base = {
        "alto": f"Evidencia sólida: en las escenas se observan estrategias claras en {low}. Ayuda mantener en el puesto los canales y apoyos que las hacen posibles.",
        "medio": f"Evidencia funcional: en las escenas aparecen estrategias útiles en {low}, aunque no en todas las situaciones. Ayudan instrucciones por escrito y ejemplos completados.",
        "bajo": f"Evidencia inicial: en las escenas se observan pocas estrategias todavía en {low}. No describe a la persona: describe estas respuestas. Ayudan ejemplos resueltos y una persona de referencia.",
    }[tier]
    return {
        "explicacion": base,
        "entrevista": f"Puede preparar un ejemplo concreto de su experiencia que ilustre cómo aplica {low} en la práctica.",
        "fortaleza": "aporta estrategias observables en las escenas que conviene citar con un ejemplo real en procesos de selección.",
        "porque_afecta": f"sin apoyos, las tareas donde {low} se pone a prueba pueden quedar sin una vía clara; con ejemplos y canal de consulta, se sostienen mejor.",
        "acciones": [
            f"Buscar un curso corto o recurso gratuito centrado específicamente en {low}.",
            "Practicar la competencia en situaciones reales o simuladas al menos una vez por semana.",
            "Pedir feedback explícito sobre esta competencia a un mentor, formador o responsable de Teamworkz.",
        ],
    }


# Detecta un "Puesto en Empresa" limpio en una línea de experiencia del CV
# (formato habitual: "Gerente en Asociación X, 2018-2021") para poder anclar
# la sugerencia de entrevista de la competencia mejor puntuada a un dato
# REAL de la persona, en vez de quedarse siempre en un ejemplo genérico.
# Deliberadamente conservador: si no encaja con este patrón concreto, no se
# usa nada (mejor generico que inventar una relación forzada o incorrecta).
_ROLE_AT_COMPANY_RE = re.compile(r"^([A-Za-zÁÉÍÓÚÜÑáéíóúüñ][\w\s/áéíóúüñÁÉÍÓÚÜÑ]{2,50}?)\s+en\s+([A-Za-zÁÉÍÓÚÜÑ][\w\s.,&/áéíóúüñÁÉÍÓÚÜÑ]{2,50}?)(?:,\s*\d|\s*\(|$)")


def _extract_role_at_company(experiencia_lines: List[str]) -> str | None:
    for line in experiencia_lines or []:
        clean = line.strip(" -•\t")
        m = _ROLE_AT_COMPANY_RE.match(clean)
        if not m:
            continue
        rol, empresa = m.group(1).strip(), m.group(2).strip()
        if rol and empresa:
            return f"su etapa como {rol.lower()} en {empresa}"
    return None


def _build_competencias(soft_skills: List[Dict[str, Any]], experiencia_lines: List[str] | None = None) -> Dict[str, Any]:
    competencias = []
    for s in soft_skills:
        nombre = str(s.get("skill") or "Competencia").strip()
        key = _normalize_key(nombre)
        try:
            score = int(round(float(s.get("score", 0) or 0)))
        except (TypeError, ValueError):
            score = 0
        score = max(0, min(100, score))
        # El nivel mostrado ("Alto/Medio/Bajo") y el contenido explicativo
        # DEBEN salir de la MISMA clasificación -- antes el nivel mostrado
        # podia venir tal cual del frontend (con su propio criterio interno)
        # mientras el texto se elegia con otro umbral distinto, lo que podia
        # producir un nivel "Bajo" acompañado de un texto que describe un
        # comportamiento "adecuado"/medio. Bug real reportado por un usuario.
        tier = _tier_key(score, key)
        nivel = EVIDENCE_BAND[tier]
        content = COMPETENCY_CONTENT.get(key)
        tier_content = (content or {}).get(tier) or _generic_competency_content(nombre, tier)
        que_mide = (content or {}).get("que_mide") or f"Capacidad evaluada mediante escenarios simulados dentro de EvalúaTE relacionados con {nombre.lower()}."
        categoria = SKILL_CATEGORY.get(key, "Otras Competencias Evaluadas")
        competencias.append({
            "nombre": nombre,
            "puntuacion": score,
            "nivel": nivel,
            "explicacion": tier_content["explicacion"],
            "_categoria": categoria,
            "_que_mide": que_mide,
            "_entrevista": tier_content.get("entrevista", ""),
            "_fortaleza": tier_content.get("fortaleza", ""),
            "_porque_afecta": tier_content.get("porque_afecta", ""),
            "_acciones": tier_content.get("acciones") or [],
        })

    # Agrupar por categoría (Cognitivas / Interpersonales /
    # Intrapersonales), respetando CATEGORY_ORDER, igual que un informe de
    # consultoría real -- una lista plana de 10 competencias sin agrupar es
    # mucho más difícil de leer y se siente menos "profesional".
    by_category: Dict[str, list] = {}
    for c in competencias:
        by_category.setdefault(c["_categoria"], []).append(c)

    def _strip_internal(c: dict) -> dict:
        return {"nombre": c["nombre"], "puntuacion": c["puntuacion"], "nivel": c["nivel"], "explicacion": c["explicacion"]}

    perfil_competencias = [
        {"categoria": cat, "competencias": [_strip_internal(c) for c in by_category[cat]]}
        for cat in CATEGORY_ORDER if cat in by_category
    ]

    ranked = sorted(competencias, key=lambda c: c["puntuacion"], reverse=True)
    # IMPORTANTE: seleccionar fortalezas/áreas de mejora por el MISMO "tier"
    # que ya determina el texto de cada competencia (_tier_key), no por
    # umbrales ad-hoc distintos (70/60) -- si no, una competencia "Medio"
    # (con una explicación tranquila en "Perfil de Competencias") podía
    # terminar TAMBIÉN en "Áreas de Mejora" con un "PLAN DE CAPACITACIÓN
    # INMEDIATA" alarmista, o en "Fortalezas Principales" calificada de
    # "resultado destacado" sin serlo realmente. Bug real de coherencia.
    alto_tier = [c for c in ranked if _tier_key(c["puntuacion"], _normalize_key(c["nombre"])) == "alto"]
    bajo_tier = sorted((c for c in ranked if _tier_key(c["puntuacion"], _normalize_key(c["nombre"])) == "bajo"), key=lambda c: c["puntuacion"])
    fuertes = alto_tier[:2]
    debiles = bajo_tier[:2]
    # Si NINGUNA competencia alcanza el tier "alto"/"bajo" (perfil homogéneo
    # en "Medio"), se sigue mostrando la mejor/peor relativa para no dejar
    # las secciones vacías, pero con un texto que no finge un nivel que no
    # existe -- ver fuertes_es_fallback/debiles_es_fallback más abajo.
    fuertes_es_fallback = not fuertes
    debiles_es_fallback = not debiles
    if not fuertes:
        fuertes = ranked[:1]
    if not debiles:
        debiles = ranked[-1:]

    # Personaliza la sugerencia de entrevista de la competencia MEJOR
    # puntuada con un anclaje real del CV, cuando se puede detectar con
    # confianza -- el resto de competencias conserva el texto genérico del
    # banco de contenido (mejor genérico que forzar una relación incorrecta).
    anchor = _extract_role_at_company(experiencia_lines)
    if ranked and anchor:
        ranked[0]["_entrevista"] = (
            f"Puede anclar este resultado en {anchor}, describiendo una situación concreta de esa etapa donde "
            f"haya demostrado {ranked[0]['nombre'].lower()}."
        )

    fortalezas_principales = []
    for c in fuertes:
        if fuertes_es_fallback:
            fortalezas_principales.append({
                "nombre": c["nombre"].upper(),
                "explicacion_practica": (
                    "Aunque ninguna competencia alcanza todavía evidencia sólida, la evidencia "
                    f"comparativamente más clara del perfil está en {c['nombre'].lower()}. "
                    "Conviene seguir reforzándola mientras se trabajan el resto de competencias."
                ),
            })
        else:
            fortalezas_principales.append({
                "nombre": c["nombre"].upper(),
                "explicacion_practica": (
                    f"La evaluación muestra evidencia sólida en {c['nombre'].lower()}: "
                    f"{c['_fortaleza'] or 'estrategias observables en las escenas que conviene citar con un ejemplo real.'}"
                ),
            })

    areas_mejora = []
    for c in debiles:
        if debiles_es_fallback:
            areas_mejora.append({
                "nombre": c["nombre"].upper(),
                "porque_afecta": (
                    f"La evidencia en {c['nombre'].lower()} es, dentro de un perfil por lo "
                    "demás equilibrado, la comparativamente menos clara. No es un motivo de alarma, pero "
                    "reforzarla puede terminar de redondear el perfil."
                ),
                "como_mejorar": "SUGERENCIA DE REFUERZO CONTINUO:",
                "acciones_concretas": c["_acciones"] or [
                    f"Buscar un curso corto o recurso gratuito centrado específicamente en {c['nombre'].lower()}.",
                    "Practicar la competencia en situaciones reales o simuladas al menos una vez por semana.",
                    "Pedir feedback explícito sobre esta competencia a un mentor, formador o responsable de Teamworkz.",
                ],
            })
        else:
            areas_mejora.append({
                "nombre": c["nombre"].upper(),
                "porque_afecta": (
                    f"La evidencia inicial en {c['nombre'].lower()}: "
                    f"{(c['_porque_afecta'] or 'sin apoyos, estas situaciones pueden quedar sin una vía clara; con ajustes concretos se sostienen mejor').rstrip('.')}."
                ),
                "como_mejorar": "APOYOS Y PRÓXIMOS PASOS:",
                "acciones_concretas": c["_acciones"] or [
                    f"Buscar un curso corto o recurso gratuito centrado específicamente en {c['nombre'].lower()}.",
                    "Practicar la competencia en situaciones reales o simuladas al menos una vez por semana.",
                    "Pedir feedback explícito sobre esta competencia a un mentor, formador o responsable de Teamworkz.",
                ],
            })

    resultados_juegos = [
        {
            "juego": c["nombre"],
            "que_mide": f"DIMENSIÓN: {c['_que_mide']}",
            "resultado": c['nivel'],
            # No repite el párrafo de "Perfil de Competencias" (bug real
            # reportado: el mismo texto aparecía dos veces en el informe) --
            # aquí se confirma el patrón de comportamiento durante la
            # dinámica y se remite al detalle ya explicado más arriba.
            "interpretacion": (
                f"Qué significa: {c['nivel'].lower()} en las escenas de esta competencia, coherente con el "
                "detalle y los ajustes descritos en el apartado 'Perfil de Competencias'."
            ),
            "aplicacion_entrevista": (
                f"Transferencia a Entrevista: {c['_entrevista'] or 'puede argumentar este resultado citando ejemplos concretos de su experiencia.'} "
                "Estructura la respuesta en formato STAR (Situación, Tarea, Acción, Resultado) para que sea clara, "
                "concreta y fácil de seguir para quien entrevista."
            ),
        }
        for c in competencias
    ]

    return {
        "perfil_competencias": perfil_competencias,
        "fortalezas_principales": fortalezas_principales,
        "areas_mejora": areas_mejora,
        "resultados_juegos": resultados_juegos,
    }


def _build_accion(job_prefs: Dict[str, Any], puntuacion_global: int, top_fortalezas: List[Dict[str, Any]] | None = None) -> Dict[str, Any]:
    top_fortalezas = top_fortalezas or []
    areas = [a for a in (job_prefs.get("areas") or []) if isinstance(a, str) and a.strip()] or ["su área profesional de interés"]
    needs = [n for n in (job_prefs.get("needs") or []) if isinstance(n, str) and n.strip()]
    work_mode = str(job_prefs.get("workMode") or job_prefs.get("work_mode") or "").lower()

    # Detecta si el candidato ha pedido "remoto" para un oficio que, por su
    # propia naturaleza, no se puede ejercer en remoto (ver ON_SITE_ONLY_KEYWORDS).
    # El informe debe SEÑALAR esa incoherencia en vez de repetirla sin más --
    # es exactamente el tipo de error que hace que un informe automático
    # parezca que "no se entera" de lo que ha dicho el candidato.
    wants_remote = work_mode.startswith("remot")
    conflict_areas = [a for a in areas if wants_remote and _requires_on_site_presence(a)]
    coherencia_notas: List[str] = []

    entornos_ideales: List[str] = []
    if conflict_areas:
        area_txt = " y ".join(conflict_areas)
        aviso = (
            f"Aviso: {area_txt} es un oficio que requiere presencia física (trato directo con clientes o "
            "pacientes, manipulación de materiales o herramientas, uso de instalaciones concretas). El "
            "teletrabajo al 100% no es viable en la inmensa mayoría de sus puestos, aunque se haya indicado "
            "como preferencia -- se ajusta la modalidad a presencial (o híbrida solo para tareas administrativas) "
            "para que el resto del informe sea realista."
        )
        entornos_ideales.append(aviso)
        entornos_ideales.append(f"Puestos presenciales dentro de {areas[0]}, en un centro de trabajo físico.")
        coherencia_notas.append(aviso)
    else:
        entornos_ideales.append(f"Puestos dentro de {areas[0]}, alineados con el interés declarado por la persona candidata.")
        entornos_ideales.append(
            WORK_MODE_TEXT.get(work_mode, "un entorno de trabajo flexible que se pueda adaptar según necesidad").capitalize()
        )
    if needs:
        entornos_ideales.append("Entornos que contemplen: " + "; ".join(needs[:3]) + ".")
    entornos_ideales.append(
        "Equipos con procesos claros, feedback frecuente y acompañamiento durante la incorporación."
    )

    roles_recomendados = []
    for area in areas[:2]:
        on_site_only = wants_remote and _requires_on_site_presence(area)
        # La demanda laboral es un hecho del MERCADO (cuántas ofertas hay en
        # ese sector), no una propiedad del candidato -- no depende de
        # `puntuacion_global` (eso mide la empleabilidad de la persona, no
        # la demanda del sector). Antes se conflaban ambos conceptos: un
        # candidato con puntuación alta veía "Demanda laboral: ALTA" para
        # CUALQUIER área, aunque fuera un sector realmente con poca demanda.
        # Sin datos reales de mercado, se usa un valor neutro y honesto.
        demanda = "MEDIA"
        modalidad = "Presencial" if on_site_only else (work_mode.capitalize() if work_mode else "A definir según la oferta")
        nivel = "Mid-level" if _puntuacion_global_tier(puntuacion_global) == "alto" else "Junior"
        encaje_nivel = (
            "un punto de partida razonable para posiciones de entrada en este ámbito"
            if nivel == "Junior" else
            "un perfil ya consolidado para posiciones con cierta autonomía en este ámbito, no solo de entrada"
        )
        por_que_encaja = (
            f"Justificación de encaje temporal: la persona candidata ha mostrado interés explícito en {area} y "
            f"las bandas de evidencia de sus actividades se detallan competencia a competencia en este informe, "
            f"{encaje_nivel}."
        )
        if on_site_only:
            por_que_encaja += (
                f" Se indicó preferencia por trabajo remoto, pero {area.lower()} requiere presencia física en la "
                "mayoría de sus puestos; la modalidad se ajusta a presencial para reflejar la realidad del sector."
            )
        roles_recomendados.append({
            "titulo": f"Especialista en {area}" if nivel == "Mid-level" else f"Auxiliar/Especialista Junior en {area}",
            "nivel": nivel,
            "modalidad": modalidad,
            "por_que_encaja": por_que_encaja,
            "demanda_laboral": demanda,
        })

    pivot: Dict[str, Any] | None = None
    if conflict_areas:
        pivot_area = conflict_areas[0]
        pivot = _pivot_family(pivot_area)
        for titulo, motivo in pivot["roles"]:
            roles_recomendados.append({
                "titulo": titulo,
                "nivel": "Mid-level" if _puntuacion_global_tier(puntuacion_global) == "alto" else "Junior",
                "modalidad": "Remoto",
                "por_que_encaja": (
                    "Justificación de encaje temporal: dado que el trabajo 100% remoto en "
                    f"{pivot_area.lower()} no es viable de forma presencial, este pivote permite mantener el objetivo "
                    f"de trabajar en remoto {motivo}"
                ),
                # Idem: no depende de la puntuación del candidato. Se marca
                # "MEDIA-ALTA" de forma fija porque la atención al cliente y
                # la gestión de e-commerce en remoto son, en general, perfiles
                # con demanda real en el mercado actual -- no por la
                # puntuación de esta persona en concreto.
                "demanda_laboral": "MEDIA-ALTA",
            })

    dias_30 = [
        "Actualizar y pulir el CV incorporando los puntos fuertes detectados en este informe.",
        f"Enviar activamente candidaturas a ofertas relacionadas con {areas[0]}, al menos 3-5 por semana.",
        "Preparar un guion breve de 2-3 minutos para presentarse en entrevistas, apoyado en los resultados de este informe.",
    ]
    dias_60 = [
        "Completar una formación corta o certificación gratuita relacionada con las áreas de mejora detectadas.",
        "Actualizar el perfil de LinkedIn (o portfolio, según el sector) con la experiencia y competencias reales.",
        "Contactar activamente con la red de Teamworkz y otras entidades de intermediación laboral especializadas.",
    ]
    dias_90 = [
        "Realizar al menos una simulación de entrevista con feedback de un tercero.",
        "Revisar y ajustar la estrategia de búsqueda según los resultados obtenidos hasta el momento.",
        "Consolidar los aprendizajes del proceso en un documento de seguimiento personal.",
    ]

    estrategia_busqueda = [
        f"Priorizar portales y empresas especializadas en {areas[0]} y en empleo inclusivo/con apoyo.",
        "Activar la red de contactos personal y profesional explicando de forma clara el objetivo laboral.",
        "Hacer seguimiento de cada candidatura enviada (fecha, empresa, estado) para no perder oportunidades.",
        "Adaptar el CV y la carta de presentación a cada oferta relevante, destacando las competencias con evidencia más sólida.",
        "Participar en ferias de empleo, jornadas de intermediación laboral o eventos del sector de interés.",
    ]

    herramientas_recomendadas = [
        {"nombre": "LinkedIn", "para_que_sirve": "Visibilidad profesional, red de contactos y acceso a ofertas del sector."},
        {"nombre": "Portales de empleo especializados", "para_que_sirve": "Búsqueda activa y postulación a ofertas relacionadas con el área de interés."},
        {"nombre": "Canva", "para_que_sirve": "Diseñar un CV visualmente claro y profesional sin necesidad de conocimientos de diseño."},
    ]
    if pivot:
        herramientas_recomendadas = [
            {"nombre": nombre, "para_que_sirve": desc} for nombre, desc in pivot["tools"]
        ] + herramientas_recomendadas

    recomendaciones_personalizadas = [
        f"Enfocar la búsqueda inicial en {areas[0]}, donde la persona candidata ha mostrado mayor interés.",
        "Apoyarse en las fortalezas detectadas en la evaluación al preparar entrevistas.",
        "Trabajar de forma activa, aunque progresiva, las áreas de mejora señaladas en este informe.",
        "Mantener actualizado el CV con logros concretos y medibles a medida que se generen.",
        "Pedir apoyo a Teamworkz u otras entidades de intermediación si el proceso se estanca más de 4-6 semanas.",
    ]
    if conflict_areas:
        recomendaciones_personalizadas.insert(
            0,
            f"Revisar la preferencia de trabajo remoto para {conflict_areas[0]}: en la práctica casi todos los "
            "puestos de este sector exigen presencia física, así que conviene abrirse a presencial o híbrido "
            "para no descartar oportunidades reales por esta condición.",
        )

    # Recursos con NOMBRE y plataforma real (no un genérico "formación
    # online relacionada con X") -- se citan solo plataformas reales y bien
    # conocidas por su dominio raíz, sin inventar un curso o URL concretos
    # que no se pueda verificar que existan.
    if pivot:
        recursos_adicionales = [
            {
                "nombre": "Formación en atención al cliente digital y venta online (Coursera, edX o Google Actívate)",
                "tipo": "FORMACIÓN HABILITANTE",
                "descripcion": (
                    f"Refuerza las competencias necesarias para el pivote remoto propuesto en {areas[0].lower()}: "
                    "atención al cliente, venta consultiva y herramientas digitales. Coursera (coursera.org), "
                    "edX (edx.org) y Google Actívate (activate.withgoogle.com) ofrecen formación gratuita y con "
                    "certificado en estas áreas."
                ),
            },
        ]
    else:
        recursos_adicionales = [
            {
                "nombre": f"Formación digital gratuita aplicable a {areas[0]} (Google Actívate y Coursera)",
                "tipo": "FORMACIÓN HABILITANTE",
                "descripcion": (
                    "Google Actívate (activate.withgoogle.com) y Coursera (coursera.org) ofrecen formación online "
                    f"gratuita y con certificado en habilidades digitales transferibles a {areas[0].lower()}."
                ),
            },
        ]
    recursos_adicionales.append({
        "nombre": "Orientación laboral y bolsa de empleo de Fundación ONCE / Fundación Universia",
        "tipo": "FORMACIÓN COMPLEMENTARIA",
        "descripcion": (
            "Fundación ONCE (fundaciononce.es) y Fundación Universia (fundacionuniversia.net) ofrecen orientación "
            "laboral gratuita y una bolsa de empleo específica para personas con discapacidad."
        ),
    })
    recursos_adicionales.append({
        "nombre": "Simulacro de entrevista con el SEPE o con Teamworkz",
        "tipo": "DESARROLLO DE HABILIDAD ESPECÍFICA",
        "descripcion": (
            "El Servicio Público de Empleo Estatal (sepe.es) y el propio equipo de Teamworkz ofrecen orientación "
            "laboral y simulacros de entrevista gratuitos; puede ayudar a transformar los resultados de este "
            "informe en argumentos sólidos durante un proceso de selección real."
        ),
    })

    _pg_tier = _puntuacion_global_tier(puntuacion_global)
    if _pg_tier == "alto":
        nivel_txt = "evidencia sólida en buena parte de las competencias"
    elif _pg_tier == "medio":
        nivel_txt = "evidencia funcional en buena parte de las competencias, con recorrido de mejora"
    else:
        nivel_txt = "evidencia inicial en buena parte de las competencias, un punto de partida para trabajar con apoyos"

    if top_fortalezas:
        top = top_fortalezas[0]
        apalancando_txt = f"apoyándote en la evidencia sólida en {top['nombre'].lower()}"
    else:
        apalancando_txt = "apoyándote en las fortalezas detectadas en la evaluación"

    if pivot:
        mensaje_final = (
            f"El objetivo inicial de ejercer {conflict_areas[0].lower()} en modalidad 100% remota presenta una "
            "incompatibilidad real con la forma en que se ejerce ese oficio hoy. Sin embargo, tu perfil tiene una "
            f"vía de pivote concreta: {apalancando_txt}, puedes posicionarte en roles de asesoramiento, atención al "
            f"cliente o gestión online dentro del mismo sector, en vez de en la ejecución física del oficio. "
            f"En conjunto, el perfil evaluado muestra {nivel_txt}, leído competencia a competencia sin promediarlas. "
            "Este informe se ha generado de forma automática, sin intervención de un modelo de IA generativa, "
            "a partir de tus respuestas, tus respuestas en las actividades y un análisis heurístico de tu CV."
        )
    else:
        mensaje_final = (
            f"En conjunto, el perfil evaluado muestra {nivel_txt}, leído competencia a competencia sin promediarlas. "
            f"Úsalo como punto de partida: {apalancando_txt}, tienes un argumento sólido que llevar a tus "
            "candidaturas, y trabajando los apoyos señalados puedes ampliar la evidencia en el resto de competencias. "
            "La empleabilidad es un proceso, no un veredicto único. Este informe se ha "
            "generado de forma automática, sin intervención de un modelo de IA generativa, a partir de tus "
            "respuestas, tus respuestas en las actividades y un análisis heurístico de tu CV."
        )

    return {
        "entornos_ideales": entornos_ideales[:5],
        "roles_recomendados": roles_recomendados,
        "plan_accion": {"dias_30": dias_30, "dias_60": dias_60, "dias_90": dias_90},
        "estrategia_busqueda": estrategia_busqueda,
        "herramientas_recomendadas": herramientas_recomendadas,
        "recomendaciones_personalizadas": recomendaciones_personalizadas,
        "recursos_adicionales": recursos_adicionales,
        "mensaje_final": mensaje_final,
        "coherencia_notas": coherencia_notas,
    }


def generate_deterministic_report(
    pdf_bytes: bytes,
    games_data: Dict[str, Any],
    prefs_data: Dict[str, Any],
    employability_score: int,
    candidate_name: str = "Candidato",
) -> Dict[str, Any]:
    """Genera el informe completo SIN IA: heurísticas deterministas sobre el
    CV (regex + puntuación por reglas) + datos estructurados de los
    minijuegos y las preferencias. Nunca lanza excepción, nunca depende de
    una API externa, y siempre devuelve una estructura completa."""
    try:
        cv_result = analyze_cv_structure_from_bytes(pdf_bytes or b"")
    except Exception as e:
        logger.warning(f"Fallo heurístico analizando el CV, se usa revisión neutra: {e}")
        cv_result = {"review": {"scores": {}}, "text": "", "sections": {}}

    review = cv_result.get("review") or {}
    text = cv_result.get("text") or ""
    sections = cv_result.get("sections") or {}

    contacto = extract_contact_info(text) if text else {}

    job_prefs = prefs_data if isinstance(prefs_data, dict) else {}

    soft_skills_raw = games_data.get("softSkills") if isinstance(games_data, dict) else None
    soft_skills = [s for s in (soft_skills_raw or []) if isinstance(s, dict) and s.get("skill")]
    # Sin actividades hechas no se inventa ninguna competencia.

    # EV-01: la identidad del informe es la del registro de esta sesión.
    # El contacto extraído del CV nunca sustituye al canal registrado
    # (evita mezclar datos de sesiones o documentos anteriores).
    datos_personales = {
        "Nombre": str(candidate_name or "Persona candidata"),
        "Ubicacion": str(job_prefs.get("location") or "No especificada"),
        "Email": str(job_prefs.get("email") or "No especificado"),
        "Telefono": str(job_prefs.get("whatsapp") or job_prefs.get("phone") or "No especificado"),
        "LinkedIn": str(contacto.get("linkedin") or "No especificado"),
    }

    analisis_cv = _build_analisis_cv(review, text, sections)
    competencias_info = _build_competencias(soft_skills, experiencia_lines=analisis_cv.get("experiencia"))

    try:
        puntuacion_global = int(employability_score)
    except (TypeError, ValueError):
        puntuacion_global = 60
    puntuacion_global = max(0, min(100, puntuacion_global))

    ranked_skills = sorted(
        (
            {"nombre": str(s.get("skill") or "").strip(), "puntuacion": int(round(float(s.get("score", 0) or 0)))}
            for s in soft_skills if s.get("skill")
        ),
        key=lambda c: c["puntuacion"], reverse=True,
    )
    top_skill = ranked_skills[0] if ranked_skills else None
    weakest_skill = ranked_skills[-1] if len(ranked_skills) > 1 else None
    # No basta con "es el más alto"/"es el más bajo" -- hay que comprobar si
    # ese resultado es REALMENTE bueno/malo en términos absolutos (mismo
    # _tier_key que ya clasifica el resto del informe) antes de usar un
    # lenguaje de "activo sólido"/"brecha urgente y motivo de descarte".
    # Si todas las competencias son altas, la más baja de todas sigue
    # siendo un tier "alto" y NO es una brecha urgente; si todas son bajas,
    # la más alta NO es un argumento sólido para una candidatura. Bug real
    # de coherencia: antes se usaba ese lenguaje siempre, sin comprobar el
    # nivel real de la puntuación.
    top_is_strength = bool(top_skill) and _tier_key(top_skill["puntuacion"]) == "alto"
    weakest_is_concern = bool(weakest_skill) and _tier_key(weakest_skill["puntuacion"]) == "bajo"

    accion = _build_accion(
        job_prefs, puntuacion_global,
        top_fortalezas=ranked_skills[:2] if top_is_strength else [],
    )
    coherencia_notas = accion.pop("coherencia_notas", [])

    # interpretacion_global: resumen por bandas, sin índice global que
    # promedie competencias distintas (propuesta aprobada 2026-12-22).
    interpretacion_parts = [_evidence_summary([c["puntuacion"] for c in ranked_skills])]
    if coherencia_notas:
        interpretacion_parts.append(
            "Ese resultado está condicionado por un desajuste real entre la preferencia de modalidad de trabajo "
            "indicada y el oficio elegido, que se detalla en el resumen ejecutivo y se corrige a lo largo del informe."
        )
    if top_is_strength and weakest_is_concern:
        interpretacion_parts.append(
            f"La evidencia sólida en {top_skill['nombre'].lower()} es el activo más claro sobre el que construir "
            f"la búsqueda, mientras que en {weakest_skill['nombre'].lower()} la evidencia es inicial y conviene "
            "trabajarla con los apoyos señalados en este informe."
        )
    elif top_is_strength:
        interpretacion_parts.append(
            f"La evidencia sólida en {top_skill['nombre'].lower()} es el activo más claro sobre el que construir "
            "la búsqueda, con el resto de competencias en evidencia funcional o sólida."
        )
    elif weakest_is_concern:
        interpretacion_parts.append(
            f"En {weakest_skill['nombre'].lower()} la evidencia es inicial: es el área donde los apoyos "
            "señalados en este informe pueden aportar más."
        )
    elif top_skill:
        interpretacion_parts.append(
            "Ninguna competencia alcanza todavía evidencia sólida: la evidencia comparativamente más clara está en "
            f"{top_skill['nombre'].lower()}, un punto de partida razonable sobre el que seguir construyendo."
        )
    interpretacion_parts.append(
        "Es una orientación basada en tus respuestas en las actividades, no un veredicto sobre tu empleabilidad "
        "ni una medición psicométrica."
    )
    interpretacion_global = " ".join(p for p in interpretacion_parts if p)

    resumen_ejecutivo = (
        f"Informe generado automáticamente (sin IA generativa) para {datos_personales['Nombre']}. "
        "Combina el análisis heurístico del CV aportado con tus respuestas en las actividades de EvalúaTE "
        "y las preferencias laborales indicadas, para ofrecer una fotografía objetiva y reproducible del "
        "perfil evaluado, sin depender de servicios externos de inteligencia artificial."
    )
    detected_tools = [t for t in analisis_cv.get("software", []) if "No se detectaron" not in t]
    extra_bits = []
    if detected_tools:
        extra_bits.append(f"en el CV se identificaron herramientas como {', '.join(detected_tools[:3])}")
    if top_skill:
        if top_is_strength:
            extra_bits.append(
                f"en las actividades se observa evidencia sólida en {top_skill['nombre'].lower()}"
            )
        else:
            extra_bits.append(
                f"en las actividades la evidencia comparativamente más clara está en {top_skill['nombre'].lower()}, "
                "con margen de mejora en el conjunto de competencias evaluadas"
            )
    if extra_bits:
        joined = " y ".join(extra_bits)
        resumen_ejecutivo += " " + joined[:1].upper() + joined[1:] + "."

    if coherencia_notas:
        resumen_ejecutivo += " " + " ".join(coherencia_notas)

    report = {
        "datos_personales": datos_personales,
        "resumen_ejecutivo": resumen_ejecutivo,
        "puntuacion_global": puntuacion_global,
        "interpretacion_global": interpretacion_global,
        "analisis_cv": analisis_cv,
        "perfil_competencias": competencias_info["perfil_competencias"],
        "fortalezas_principales": competencias_info["fortalezas_principales"],
        "areas_mejora": competencias_info["areas_mejora"],
        "resultados_juegos": competencias_info["resultados_juegos"],
        **accion,
        "generado_sin_ia": True,
    }
    # Mismo acabado que un informe de IA o guardado: solo bandas.
    return apply_evidence_bands(report)


# Frases de los textos antiguos con sesgo (pre-reescritura) que no deben
# reaparecer en informes ya guardados o redactados por IA.
_BIASED_PHRASES = [
    "señales no verbales", "necesidades implícitas", "parálisis por análisis",
    "resistencia pasiva", "puntos ciegos", "brecha más urgente",
    "motivo real de descarte", "nivel de empleabilidad alto",
    "nivel de empleabilidad medio", "puntuación global", "nota global",
    "índice global", "indice global", "plan de capacitación inmediata", "subiendo esa puntuación",
]

_GAME_ID_NAMES = {
    "decision-making": "Toma de decisiones",
    "analytical-thinking": "Pensamiento analítico",
    "creativity": "Creatividad",
    "social-influence": "Influencia social",
    "curiosity-learning": "Curiosidad y aprendizaje",
    "resilience-flexibility": "Resiliencia y flexibilidad",
    "self-awareness": "Autoconciencia",
    "empathy": "Empatía",
    "critical-thinking": "Pensamiento crítico",
    "leadership": "Liderazgo",
}


def _evidence_summary(scores: List[int]) -> str:
    """Resumen del conjunto contando bandas, sin promediar competencias."""
    if not scores:
        return ""
    counts = {"alto": 0, "medio": 0, "bajo": 0}
    for score in scores:
        counts[_tier_key(int(score))] += 1
    labels = {"alto": "evidencia sólida", "medio": "evidencia funcional", "bajo": "evidencia inicial"}
    parts = [
        f"{labels[tier]} en {counts[tier]} {'competencia' if counts[tier] == 1 else 'competencias'}"
        for tier in ("alto", "medio", "bajo") if counts[tier]
    ]
    return (
        "En el conjunto de actividades se observa " + ", ".join(parts) + ". "
        "Cada competencia se lee por separado: no se promedian entre sí ni se resumen en una sola nota."
    )


def ats_band(score: Any) -> str:
    """Compatibilidad ATS del CV en banda, sin porcentaje."""
    try:
        value = float(score or 0)
    except (TypeError, ValueError):
        value = 0
    if value >= 75:
        return "Compatibilidad alta"
    if value >= 50:
        return "Compatibilidad funcional"
    return "Compatibilidad a reforzar"


def _strip_scores(text: str) -> str:
    text = re.sub(r"\s*\(\d+\s*/\s*100\)", "", text)
    text = re.sub(r"un resultado de \d+\s*/\s*100", "la evidencia observada", text)
    text = re.sub(r"resultado destacado \(\d+\s*/\s*100\)", "evidencia sólida", text)
    text = re.sub(r"La puntuación de \d+\s*/\s*100 en", "La evidencia inicial en", text)
    text = re.sub(r"puntuación global de empleabilidad de \d+\s*/\s*100", "evidencia observada en las actividades", text)
    text = re.sub(r"puntuación global de \d+\s*/\s*100", "evidencia observada en las actividades", text)
    text = re.sub(r"\d+\s*/\s*100", "", text)
    text = re.sub(r"\d+\s+de\s+100\b", "la banda de evidencia", text)
    text = re.sub(r"de nivel (medio|alto|bajo) en esta dimensión", "en esta dimensión", text)
    text = re.sub(r"\s{2,}", " ", text)
    text = re.sub(r"\s+([.,;:])", r"\1", text)
    return text.strip()


def _clean_text(text: Any) -> Any:
    """Sin «NN/100» y sin frases sesgadas antiguas (se retiran las
    frases que las contienen; el resto del texto se conserva)."""
    if not isinstance(text, str):
        return text
    cleaned = _strip_scores(text)
    if not any(phrase in cleaned.lower() for phrase in _BIASED_PHRASES):
        return cleaned
    sentences = re.split(r"(?<=[.!?])\s+", cleaned)
    kept = [sen for sen in sentences
            if sen.strip() and not any(p in sen.lower() for p in _BIASED_PHRASES)]
    return " ".join(kept).strip()


def _scrub_obj(obj: Any) -> Any:
    if isinstance(obj, str):
        return _clean_text(obj)
    if isinstance(obj, list):
        return [_scrub_obj(item) for item in obj]
    if isinstance(obj, dict):
        return {key: _scrub_obj(value) for key, value in obj.items()}
    return obj


def _skill_key_from_name(nombre: str) -> str:
    nombre = _GAME_ID_NAMES.get(str(nombre or "").strip(), str(nombre or ""))
    key = _normalize_key(nombre)
    return re.sub(r"\s+sobresaliente$", "", key)


def apply_evidence_bands(report: Dict[str, Any]) -> Dict[str, Any]:
    """Las 10 competencias solo con banda de evidencia en el informe.

    Se aplica también a informes redactados por IA y a informes ya
    guardados al renderizarlos/exportarlos: sustituye la explicación
    de cada competencia por el texto de estrategias/ajustes, pone la
    banda como nivel, reescribe fortalezas, áreas de mejora e
    insights sin «NN/100» ni textos sesgados antiguos, retira el
    índice global de los textos (resumen por conteo de bandas) y deja
    la compatibilidad ATS en banda. El campo numérico
    `puntuacion_global` se conserva solo como contrato interno de
    datos; nunca se muestra.
    """
    if not isinstance(report, dict):
        return report
    scores: Dict[str, int] = {}
    names: Dict[str, str] = {}
    for grupo in report.get("perfil_competencias") or []:
        for comp in (grupo or {}).get("competencias") or []:
            if not isinstance(comp, dict):
                continue
            nombre = str(comp.get("nombre") or "")
            key = _skill_key_from_name(nombre)
            try:
                score = int(round(float(comp.get("puntuacion") or 0)))
            except (TypeError, ValueError):
                score = 0
            scores[key] = score
            names[key] = nombre
            tier = _tier_key(score, key)
            comp["nivel"] = EVIDENCE_BAND[tier]
            content = COMPETENCY_CONTENT.get(key, {})
            if content:
                comp["explicacion"] = content[tier]["explicacion"]
            else:
                comp["explicacion"] = _clean_text(comp.get("explicacion", ""))

    def _content_for(nombre: str):
        key = _skill_key_from_name(nombre)
        return key, COMPETENCY_CONTENT.get(key, {}), scores.get(key)

    for f in report.get("fortalezas_principales") or []:
        if not isinstance(f, dict):
            continue
        f["nombre"] = re.sub(r"\s+SOBRESALIENTE$", "", str(f.get("nombre") or ""), flags=re.IGNORECASE)
        key, content, score = _content_for(str(f.get("nombre") or ""))
        if content and score is not None:
            tier = _tier_key(score, key)
            nombre = names.get(key, str(f.get("nombre") or "").title())
            if tier == "alto":
                f["explicacion_practica"] = (
                    f"Evidencia sólida en {nombre.lower()}: "
                    f"{content[tier].get('fortaleza') or content[tier]['explicacion']}"
                )
            else:
                f["explicacion_practica"] = (
                    f"La evidencia comparativamente más clara del perfil está en {nombre.lower()}. "
                    + content[tier]["explicacion"]
                )
        else:
            f["explicacion_practica"] = _clean_text(f.get("explicacion_practica", ""))

    for m in report.get("areas_mejora") or []:
        if not isinstance(m, dict):
            continue
        m["nombre"] = re.sub(r"\s+SOBRESALIENTE$", "", str(m.get("nombre") or ""), flags=re.IGNORECASE)
        key, content, score = _content_for(str(m.get("nombre") or ""))
        if content and score is not None:
            tier = _tier_key(score, key)
            nombre = names.get(key, str(m.get("nombre") or "").title())
            if tier == "bajo":
                porque = content[tier].get("porque_afecta") or content[tier]["explicacion"]
                m["porque_afecta"] = f"Evidencia inicial en {nombre.lower()}: {porque}"
                if content[tier].get("acciones"):
                    m["acciones_concretas"] = list(content[tier]["acciones"])
            else:
                m["porque_afecta"] = content[tier]["explicacion"]
            m["como_mejorar"] = "APOYOS Y PRÓXIMOS PASOS:"
        else:
            m["porque_afecta"] = _clean_text(m.get("porque_afecta", ""))
            m["como_mejorar"] = _clean_text(m.get("como_mejorar", ""))
        # Las acciones heredadas de un informe antiguo o de IA también
        # se limpian: antes solo se sustituían en evidencia inicial y
        # una frase vetada podía quedarse en la lista.
        acciones = m.get("acciones_concretas")
        if isinstance(acciones, list):
            m["acciones_concretas"] = [
                limpia for limpia in (_clean_text(a) for a in acciones)
                if not isinstance(limpia, str) or limpia
            ]

    for j in report.get("resultados_juegos") or []:
        if not isinstance(j, dict):
            continue
        key, content, score = _content_for(str(j.get("juego") or ""))
        if content:
            tier = _tier_key(score or 0, key)
            j["juego"] = names.get(key, _GAME_ID_NAMES.get(str(j.get("juego") or ""), j.get("juego")))
            j["que_mide"] = f"DIMENSIÓN: {content['que_mide']}"
            j["resultado"] = EVIDENCE_BAND[tier]
            j["interpretacion"] = (
                f"Qué significa: {EVIDENCE_BAND[tier].lower()} en las escenas de esta competencia, "
                "coherente con el detalle y los ajustes descritos en el apartado 'Perfil de Competencias'."
            )
            entrevista = _clean_text(j.get("aplicacion_entrevista", ""))
            if not entrevista or any(p in str(j.get("aplicacion_entrevista") or "").lower() for p in _BIASED_PHRASES):
                entrevista = (
                    f"Transferencia a Entrevista: {content[tier].get('entrevista', '')} "
                    "Estructura la respuesta en formato STAR (Situación, Tarea, Acción, Resultado) para que sea clara, "
                    "concreta y fácil de seguir para quien entrevista."
                )
            j["aplicacion_entrevista"] = entrevista
        else:
            j["resultado"] = _clean_text(j.get("resultado", ""))
            j["interpretacion"] = _clean_text(j.get("interpretacion", ""))
            j["que_mide"] = _clean_text(j.get("que_mide", ""))
            j["aplicacion_entrevista"] = _clean_text(j.get("aplicacion_entrevista", ""))

    # Sin índice global en los textos: resumen por conteo de bandas.
    known_scores = [scores[k] for k in scores if k in COMPETENCY_CONTENT]
    summary = _evidence_summary(known_scores)
    if summary:
        report["resumen_evidencia"] = summary
        interpretacion = _clean_text(report.get("interpretacion_global", ""))
        if not interpretacion or "nota global" not in interpretacion:
            # Sustituye cualquier interpretación con índice/nota antigua
            # o redactada sin bandas por el resumen por bandas.
            if any(p in str(report.get("interpretacion_global") or "").lower()
                   for p in ("puntuación global", "nota global", "índice global", "indice global", "/100")) or not interpretacion:
                report["interpretacion_global"] = (
                    summary + " Es una orientación basada en tus respuestas en las actividades, "
                    "no un veredicto sobre tu empleabilidad ni una medición psicométrica."
                )
            else:
                report["interpretacion_global"] = interpretacion

    # ATS en banda (el número queda solo como dato interno).
    cv = report.get("analisis_cv")
    if isinstance(cv, dict) and cv.get("ats_compatibilidad") is not None:
        cv["ats_banda"] = ats_band(cv.get("ats_compatibilidad"))
        explicacion = _clean_text(cv.get("ats_explicacion", ""))
        cv["ats_explicacion"] = re.sub(r"\s+(?:del|de un|de)\s+\d+\s*%", "", re.sub(r"\d+\s*%", "", explicacion)).strip() if isinstance(explicacion, str) else explicacion

    # Limpieza final de todo el informe: ninguna sección con «NN/100»
    # ni frases sesgadas antiguas (resumen, roles, plan, mensaje...).
    for field in ("resumen_ejecutivo", "mensaje_final", "entornos_ideales",
                  "roles_recomendados", "plan_accion", "estrategia_busqueda",
                  "herramientas_recomendadas", "recomendaciones_personalizadas",
                  "recursos_adicionales", "analisis_cv"):
        if field in report:
            report[field] = _scrub_obj(report[field])
    if isinstance(report.get("mensaje_final"), str) and not report["mensaje_final"]:
        report["mensaje_final"] = (
            (summary + " " if summary else "")
            + "Usa este informe como punto de partida: apóyate en las competencias con evidencia "
            "más sólida y trabaja los apoyos señalados. La empleabilidad es un proceso, no un veredicto único."
        )
    if isinstance(report.get("resumen_ejecutivo"), str) and not report["resumen_ejecutivo"]:
        report["resumen_ejecutivo"] = summary
    return report
