# backend/deterministic_report.py
"""
Informe de empleabilidad con reglas fijas, sin IA generativa.

Se construye con tres fuentes: las respuestas de las actividades
(`softSkills`), las preferencias laborales y, si se sube, el CV
(`cv_structure_analyzer.py`). No depende de servicios externos: el
informe se genera siempre y al instante.
"""

from __future__ import annotations

import copy
import logging
import math
import re
import unicodedata
from typing import Any, Dict, List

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
    r"\b(nativ[oa]|lengua materna|biling[uü]e|c2|c1|b2|b1|a2|a1|fluid[oa]|avanzad[oa]|intermedi[oa]|"
    r"básic[oa]|basic[oa]|alto|medio|bajo)\b",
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

WORK_MODE_TEXT = {
    "remoto": "entornos 100 % remotos, con buena conexión a internet y autonomía para organizar el propio tiempo",
    "presencial": "entornos presenciales, con contacto directo con el equipo y rutinas estructuradas",
    "híbrido": "un esquema híbrido que combine trabajo presencial y remoto según la tarea",
    "hibrido": "un esquema híbrido que combine trabajo presencial y remoto según la tarea",
}

# Oficios que se ejercen en persona (trato directo, materiales,
# instalaciones). Si alguien pide «remoto» para uno de ellos, el informe
# lo señala. Lista no exhaustiva, sin acentos, comparada con el
# principio de cada palabra del área.
ON_SITE_ONLY_KEYWORDS = [
    "maquilla", "peluquer", "estetic", "manicur", "pedicur", "barber", "masaj",
    "fisioterap", "enfermer", "medicin", "odontolog",
    "farmac", "cocin", "camarer", "hosteler", "limpieza", "conductor",
    "conduccion", "transporte", "repart", "logistic", "almacen",
    "construccion", "albanil", "electricist", "fontaner", "mecanic", "jardiner",
    "seguridad", "vigilan", "dependient", "comercio", "cajer",
    "cuidado de personas", "cuidador", "geriatr",
    "restauracion", "panader", "carnicer", "pescader", "reposicion", "reponedor",
]
# Si el área menciona algo de esto, el trabajo sí puede ser en remoto
# («comercio electrónico», «seguridad informática», «ciberseguridad»).
REMOTE_FRIENDLY_KEYWORDS = [
    "electronic", "online", "on-line", "digital", "e-commerce", "ecommerce", "web",
    "informatic", "ciber", "software", "datos", "redes sociales", "internet",
    "telefonic", "teleoperad", "mecanograf", "programacion",
]


def _normalize_key(text: Any) -> str:
    """Minúsculas, sin acentos y sin espacios repetidos, para comparar
    nombres de competencia o de área escritos de distintas formas."""
    nfkd = unicodedata.normalize("NFKD", " ".join(str(text or "").split()).lower())
    return "".join(c for c in nfkd if not unicodedata.combining(c))


def _has_keyword(normalized: str, keywords: List[str]) -> bool:
    return any(re.search(rf"(?<![a-z]){re.escape(kw)}", normalized) for kw in keywords)


def _requires_on_site_presence(area: str) -> bool:
    normalized = _normalize_key(area)
    if _has_keyword(normalized, REMOTE_FRIENDLY_KEYWORDS):
        return False
    return _has_keyword(normalized, ON_SITE_ONLY_KEYWORDS)


# Alternativas en remoto por sector, para proponer algo concreto cuando
# el oficio elegido no se puede ejercer a distancia.
PIVOT_FAMILIES: List[Dict[str, Any]] = [
    {
        "match": ["maquilla", "peluquer", "estetic", "manicur", "pedicur", "barber", "masaj"],
        "roles": [
            ("Asesoría de belleza y estética en línea",
             "y aprovechar tu experiencia de trato directo con clientes para asesorar sobre productos y rutinas de belleza a distancia, en vez de aplicar el servicio en persona."),
            ("Atención al cliente en una tienda online de cosmética o estética",
             "y aplicar tu experiencia de atención al público al soporte comercial de una tienda online del sector."),
        ],
        "tools": [
            ("Perfect Corp / YouCam (realidad aumentada)", "Probadores virtuales de maquillaje y cosmética para asesorar a clientes sobre tonos y acabados a distancia."),
            ("Zendesk / Freshdesk", "Programas de atención al cliente por varios canales, habituales en tiendas online de belleza y cosmética."),
        ],
    },
    {
        "match": ["fisioterap", "enfermer", "medicin", "odontolog", "farmac",
                  "cuidado de personas", "cuidador", "geriatr"],
        "roles": [
            ("Teleoperador/a de orientación en salud y bienestar",
             "y aprovechar tus conocimientos del sector sanitario o asistencial para orientar a pacientes o familias por teléfono o chat, sin prestar el cuidado directo."),
            ("Gestión de citas y atención al paciente",
             "y aplicar tu conocimiento del sector a coordinar agendas, resolver dudas y dar apoyo administrativo a pacientes a distancia."),
        ],
        "tools": [
            ("Doctoralia u otros programas de gestión de citas médicas", "Herramientas habituales para coordinar agendas y comunicarse con pacientes a distancia."),
            ("Zendesk / Freshdesk", "Programas de atención al cliente para resolver dudas de pacientes o familiares por chat, correo o teléfono."),
        ],
    },
    {
        "match": ["cocin", "camarer", "hosteler", "panader", "carnicer", "pescader", "restauracion"],
        "roles": [
            ("Gestión de reservas y atención al cliente online en hostelería",
             "y aplicar tu experiencia de trato directo con clientes a gestionar reservas, reseñas y atención por redes o chat de un negocio de hostelería."),
            ("Gestión de redes sociales y pedidos online para restauración",
             "y aprovechar tu conocimiento del sector para gestionar las redes sociales, los pedidos a domicilio y la reputación online de un negocio de hostelería."),
        ],
        "tools": [
            ("TheFork, Zenchef, Glovo o Uber Eats (panel de gestión)", "Plataformas de reservas y pedidos online habituales en hostelería."),
            ("Meta Business Suite (Instagram y Facebook)", "Gestión de redes sociales y atención al cliente online para negocios de restauración."),
        ],
    },
    {
        "match": ["limpieza"],
        "roles": [
            ("Coordinación de equipos de limpieza (gestión de turnos a distancia)",
             "y aplicar tu conocimiento del oficio a planificar turnos, seguir incidencias y coordinar equipos desde una oficina o desde casa."),
            ("Atención al cliente en una empresa de servicios de limpieza",
             "y resolver incidencias, presupuestos y reclamaciones de clientes por teléfono o chat, con el conocimiento directo del servicio."),
        ],
        "tools": [
            ("Programas de gestión de turnos (When I Work, Deputy)", "Herramientas para planificar y coordinar equipos de limpieza a distancia."),
            ("Zendesk / Freshdesk", "Programas de atención al cliente para gestionar incidencias y reclamaciones del servicio."),
        ],
    },
    {
        "match": ["conductor", "conduccion", "transporte", "repart", "logistic", "almacen", "reposicion", "reponedor"],
        "roles": [
            ("Coordinación de operaciones y atención al cliente en logística",
             "y aplicar tu conocimiento del trabajo de almacén o reparto a coordinar rutas, incidencias y comunicación con clientes desde un puesto de gestión."),
            ("Gestión de inventario y soporte de una tienda online",
             "y aprovechar tu experiencia en almacén para dar soporte a distancia en la gestión de existencias, pedidos e incidencias de una tienda online."),
        ],
        "tools": [
            ("SAP u Odoo (gestión de inventario)", "Programas de gestión logística y de existencias habituales en empresas con almacén."),
            ("Zendesk / Freshdesk", "Programas de atención al cliente para gestionar incidencias de pedidos y envíos."),
        ],
    },
    {
        "match": ["construccion", "albanil", "electricist", "fontaner", "mecanic", "jardiner"],
        "roles": [
            ("Asesoría técnica de atención al cliente (reformas e instalaciones)",
             "y aplicar tu conocimiento técnico del oficio a atender presupuestos, dudas técnicas e incidencias de clientes por teléfono o chat."),
            ("Gestión de presupuestos y seguimiento de obra online",
             "y aprovechar tu experiencia en el oficio para preparar presupuestos y seguir a distancia los pedidos de material."),
        ],
        "tools": [
            ("Programas de presupuestos (CYPE, Presto)", "Herramientas habituales para preparar y gestionar presupuestos de obra o instalaciones a distancia."),
            ("WhatsApp Business o Zendesk", "Canales de atención al cliente para resolver dudas técnicas o de seguimiento de obra a distancia."),
        ],
    },
    {
        "match": ["seguridad", "vigilan", "dependient", "comercio", "cajer"],
        "roles": [
            ("Teleoperador/a de atención al cliente y ventas",
             "y llevar tu experiencia de trato directo con el público a un canal de atención por teléfono, chat o correo."),
            ("Gestión de una tienda online",
             "y aplicar tu conocimiento de la tienda física a gestionar el catálogo, los pedidos y la atención al cliente de una tienda online."),
        ],
        "tools": [
            ("Shopify o WooCommerce", "Plataformas de tienda online donde aplicar la experiencia de venta y atención al cliente en persona."),
            ("Zendesk / Freshdesk", "Programas de atención al cliente por varios canales para resolver consultas y reclamaciones a distancia."),
        ],
    },
]

_GENERIC_PIVOT = {
    "roles": [
        ("Teleoperador/a de atención al cliente",
         "y llevar tu experiencia en el oficio a un canal de atención por teléfono, chat o correo."),
        ("Gestión administrativa online",
         "y aplicar tu conocimiento del sector a tareas de gestión, seguimiento y coordinación que sí se pueden hacer a distancia."),
    ],
    "tools": [
        ("Zendesk / Freshdesk", "Programas de atención al cliente por varios canales, útiles en la mayoría de puestos en remoto."),
    ],
}


def _pivot_family(area: str) -> Dict[str, Any]:
    normalized = _normalize_key(area)
    for family in PIVOT_FAMILIES:
        if _has_keyword(normalized, family["match"]):
            return family
    return _GENERIC_PIVOT


# ---------------------------------------------------------------------------
# Contenido de las 10 competencias que evalúan las actividades
# (nuevo-frontend/src/data/games.ts). Una competencia que no esté aquí
# usa la plantilla de _generic_competency_content.
# ---------------------------------------------------------------------------
COMPETENCY_CONTENT: Dict[str, Dict[str, Any]] = {
    "toma de decisiones": {'que_mide': 'Elegir una acción entre alternativas teniendo en cuenta plazo, consecuencias e '
                 'información disponible, comunicar la elección a quien afecta y revisarla si aparece '
                 'información nueva.',
     'alto': {'explicacion': 'Evidencia sólida: en las situaciones se observan estrategias claras para '
                             'decidir con plazo y consecuencias a la vista: ordenar por fecha de '
                             'entrega, proteger el envío urgente, negociar una hora concreta y '
                             'comunicar el cambio de prioridad por escrito. Ayuda mantener esos '
                             'canales en el puesto: plazos explícitos, autoridad clara para decidir lo '
                             'reversible y confirmación escrita de los cambios.',
              'entrevista': "Puedes citar una decisión laboral reciente y explicar el plazo, las alternativas y cómo comunicaste la elección a quien afectaba.",
              'fortaleza': 'aporta decisiones trazables: plazo, alternativa elegida y comunicación a '
                           'quien afecta.'},
     'medio': {'explicacion': 'Evidencia funcional: en las situaciones aparecen estrategias útiles para '
                              'decidir, aunque no siempre se comprueba el plazo o se comunica la '
                              'elección a quien afecta. Ayudan una lista de prioridades visible, '
                              'plazos por escrito y acordar qué decisiones se pueden tomar sin esperar '
                              'validación.',
               'entrevista': "Puedes explicar cómo ordenas dos tareas con plazos distintos y cómo confirmas el orden con tu responsable."},
     'bajo': {'explicacion': 'Evidencia inicial: en las situaciones se observan pocas estrategias todavía '
                             'para elegir entre alternativas con plazo y consecuencias. No describe a '
                             'la persona: describe estas respuestas. Ayudan prioridades explícitas por '
                             'escrito, ejemplos de decisiones frecuentes ya resueltas y una persona de '
                             'referencia para confirmar el orden cuando dos plazos compiten.',
              'entrevista': "Puedes mostrar qué apoyo usas para decidir: una lista de prioridades, una confirmación por escrito o una persona de referencia.",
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
     'alto': {'explicacion': 'Evidencia sólida: en las situaciones se observan estrategias claras de '
                             'análisis: comparar datos con la regla esperada, agrupar por el criterio '
                             'que pide la decisión, detectar una instrucción ambigua y no afirmar una '
                             'causa con un solo dato. Esas estrategias sirven en inventario, control '
                             'de calidad y revisión de procesos.',
              'entrevista': "Puedes describir una discrepancia que detectaste al comparar dos fuentes y cómo la documentaste.",
              'fortaleza': 'aporta análisis comprobable: datos comparados, criterio explícito y '
                           'discrepancias documentadas.'},
     'medio': {'explicacion': 'Evidencia funcional: en las situaciones aparecen estrategias de análisis '
                              'útiles, aunque a veces falta relacionar los datos entre sí o confirmar '
                              'el criterio antes de aplicar. Ayudan ejemplos completados, el criterio '
                              'de agrupación por escrito y tiempo para recontar o verificar antes de '
                              'informar.',
               'entrevista': "Puedes explicar un caso en el que agrupaste datos por un criterio y qué decisión salió de ahí."},
     'bajo': {'explicacion': 'Evidencia inicial: en las situaciones se observan pocas estrategias todavía '
                             'para descomponer un problema y comparar datos. No describe a la persona: '
                             'describe estas respuestas. Ayudan plantillas con el criterio ya '
                             'definido, un ejemplo resuelto del mismo tipo de tarea y poder pedir '
                             'aclaración por escrito sin penalización.',
              'entrevista': "Puedes mostrar la plantilla o el ejemplo que usas para analizar datos paso a paso.",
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
     'alto': {'explicacion': 'Evidencia sólida: en las situaciones se observan estrategias claras para '
                             'generar alternativas útiles dentro de las restricciones: adaptar el '
                             'material disponible, proponer por escrito con un ejemplo para probar y '
                             'comprobar la mejora con una medida. La novedad se combina con '
                             'viabilidad, coste y accesibilidad.',
              'entrevista': "Puedes mostrar una adaptación propia que resolvió una falta de material o un proceso lento, y cómo comprobaste que funcionaba.",
              'fortaleza': 'aporta alternativas viables dentro de las restricciones reales del puesto, '
                           'no solo ideas nuevas.'},
     'medio': {'explicacion': 'Evidencia funcional: en las situaciones aparecen alternativas útiles, '
                              'aunque no siempre se comprueban o se ajustan a todas las restricciones '
                              'de la situación. Ayudan poder proponer por escrito o en un tablero '
                              'asíncrono, conocer el presupuesto y el margen de prueba antes de '
                              'generar opciones.',
               'entrevista': "Puedes explicar una mejora pequeña que propusiste y qué restricción tuviste en cuenta (tiempo, coste o seguridad)."},
     'bajo': {'explicacion': 'Evidencia inicial: en las situaciones se observan pocas estrategias todavía '
                             'para buscar una alternativa cuando la forma habitual no funciona. No '
                             'describe a la persona: describe estas respuestas. Ayudan ejemplos de '
                             'adaptaciones ya usadas en el equipo, pruebas pequeñas reversibles y '
                             'dejar claro qué restricciones son fijas y cuáles se pueden mover.',
              'entrevista': "Puedes citar una solución conocida que adaptaste a una situación distinta.",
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
     'alto': {'explicacion': 'Evidencia sólida: en las situaciones se observan estrategias claras para '
                             'proponer y acordar: responder a la objeción con datos, ofrecer una '
                             'prueba limitada, explicar un cambio por escrito con ejemplo y pedir '
                             'ayuda con tiempo, plazo y salida. Esas estrategias funcionan también sin '
                             'hablar en público.',
              'entrevista': "Puedes describir una propuesta que sacaste adelante respondiendo a una objeción con datos o con una prueba pequeña.",
              'fortaleza': 'aporta propuestas que se pueden acordar: objeción recogida, datos y '
                           'siguiente paso concreto.'},
     'medio': {'explicacion': 'Evidencia funcional: en las situaciones aparecen propuestas comprensibles, '
                              'aunque no siempre se recoge la objeción de la otra persona o se cierra '
                              'un siguiente paso concreto. Ayudan canales escritos, pruebas pequeñas '
                              'con criterio de revisión y acordar de antemano cómo se resuelven los '
                              'desacuerdos de reparto.',
               'entrevista': "Puedes explicar cómo presentas un cambio por escrito para que llegue también a otros turnos."},
     'bajo': {'explicacion': 'Evidencia inicial: en las situaciones se observan pocas estrategias todavía '
                             'para presentar una propuesta y acordar un siguiente paso. No describe a '
                             'la persona: describe estas respuestas. Ayudan guiones breves para '
                             'peticiones frecuentes, poder proponer por escrito y una persona de '
                             'referencia cuando un desacuerdo no se cierra entre las partes.',
              'entrevista': "Puedes mostrar un guion breve que usas para pedir ayuda o proponer un cambio.",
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
     'alto': {'explicacion': 'Evidencia sólida: en las situaciones se observan estrategias claras de '
                             'aprendizaje en el puesto: elegir formación según la tarea real, '
                             'practicar en un entorno seguro anotando dudas, preguntar por el canal '
                             'que funciona y probar mejoras en pequeño registrando el resultado.',
              'entrevista': "Puedes citar algo que aprendiste hace poco para tu trabajo y cómo lo practicaste antes de aplicarlo.",
              'fortaleza': 'aporta aprendizaje aplicado al puesto: práctica segura, dudas concretas y '
                           'registro de lo aprendido.'},
     'medio': {'explicacion': 'Evidencia funcional: en las situaciones aparecen estrategias de aprendizaje '
                              'útiles, aunque a veces falta la práctica segura o registrar lo '
                              'aprendido para aplicarlo después. Ayudan manuales en texto, vídeos '
                              'subtitulados, pedidos o casos de prueba y tiempo protegido para '
                              'formarse dentro del horario.',
               'entrevista': "Puedes explicar cómo aprendes una herramienta nueva: fuente, práctica y a quién preguntas las dudas."},
     'bajo': {'explicacion': 'Evidencia inicial: en las situaciones se observan pocas estrategias todavía '
                             'para buscar información o practicar algo nuevo en el puesto. No describe '
                             'a la persona: describe estas respuestas. Ayudan una ruta de aprendizaje '
                             'escrita paso a paso, práctica sin riesgo antes de la tarea real y poder '
                             'preguntar dudas concretas por correo o chat.',
              'entrevista': "Puedes mostrar la ruta de aprendizaje que sigues cuando empiezas con una herramienta nueva.",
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
            "explicacion": "Evidencia sólida: en las situaciones se observan estrategias claras para recuperar una vía de trabajo viable tras un cambio, un error o más carga: pedir la información que falta, ordenar por plazo, avisar y renegociar prioridades. Ayuda mantener esos canales disponibles en el puesto: cambios avisados por escrito, prioridades explícitas y margen para reorganizar la tarea.",
            "entrevista": "Puedes citar un cambio importante (de sector, de modalidad de trabajo o de equipo) al que te adaptaste con éxito.",
            "fortaleza": "aporta estabilidad operativa justo en los momentos en que un equipo más lo necesita: durante el cambio.",
        },
        "medio": {
            "explicacion": "Evidencia funcional: en las situaciones aparecen estrategias útiles ante cambios, errores o más carga, aunque no en todas las situaciones: a veces se actúa sin pedir la información que falta o sin avisar. Ayudan los cambios avisados por escrito, una prioridad explícita cuando todo urge y poder renegociar la carga antes de saturarse.",
            "entrevista": "Puedes describir cómo gestionaste un cambio de tarea o de prioridades sin que afectara a tu rendimiento.",
        },
        "bajo": {
            "explicacion": "Evidencia inicial: en las situaciones se observan pocas estrategias todavía para retomar el trabajo tras un cambio, un error o más carga. No describe a la persona: describe estas respuestas. Ayudan instrucciones por escrito, cambios avisados con margen, una lista de prioridades y una persona de referencia para consultar sin interrumpir.",
            "entrevista": "Puedes mostrar qué estrategia concreta estás usando para gestionar mejor el cambio o la incertidumbre.",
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
     'alto': {'explicacion': 'Evidencia sólida: en las situaciones se observan estrategias claras de '
                             'gestión del propio trabajo: detectar el atasco o la sobrecarga pronto, '
                             'poner un límite con criterio de cambio, comunicar lo necesario por el '
                             'canal viable y usar las preferencias que ayudan a concentrarse.',
              'entrevista': "Puedes describir cómo detectas que te estás atascando o sobrecargando y qué ajuste aplicas.",
              'fortaleza': 'aporta gestión fiable de la propia carga: señales tempranas, ajustes y '
                           'comunicación a tiempo.'},
     'medio': {'explicacion': 'Evidencia funcional: en las situaciones aparecen estrategias útiles para '
                              'reconocer límites y preferencias, aunque no siempre se ajusta la carga '
                              'o se comunica a tiempo. Ayudan pausas breves aceptadas avisando por '
                              'chat, poder responder por escrito y acordar cómo pedir ayuda específica '
                              'sin interrumpir.',
               'entrevista': "Puedes explicar qué tareas te ayudan a concentrarte y cómo lo comunicas al organizar turnos."},
     'bajo': {'explicacion': 'Evidencia inicial: en las situaciones se observan pocas estrategias todavía '
                             'para anticipar el efecto del propio estado o carga en el trabajo. No '
                             'describe a la persona: describe estas respuestas. Ayudan señales '
                             'acordadas de sobrecarga, un plan breve «si pasa esto, hago esto otro» y '
                             'ajustes del entorno (auriculares, sala tranquila, bloques de trabajo) '
                             'disponibles sin tener que justificarlos cada vez.',
              'entrevista': "Puedes mostrar un plan breve de ajuste: la señal que reconoces y la acción que aplicas.",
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
            "explicacion": "Evidencia sólida: en las situaciones se observan estrategias claras de comprensión y apoyo en el trabajo: preguntar qué necesita la otra persona, ofrecer ayuda concreta o espacio, y reparar un problema sin culpar. Esas estrategias funcionan en atención a clientes y en equipo, también por canales escritos.",
            "entrevista": "Puedes describir una situación de atención al público en la que tu empatía convirtió una queja o un problema en una experiencia positiva.",
            "fortaleza": "aporta estrategias de apoyo que funcionan con clientes y en equipo, también por canales escritos.",
        },
        "medio": {
            "explicacion": "Evidencia funcional: en las situaciones aparecen estrategias de apoyo útiles, aunque no siempre se comprueba qué necesita la otra persona antes de actuar. Ayuda poder preguntar directamente (también por escrito) y ofrecer opciones concretas de ayuda o de espacio.",
            "entrevista": "Puedes explicar cómo preguntas directamente qué necesita un cliente o una compañera, también por escrito, antes de actuar.",
        },
        "bajo": {
            "explicacion": "Evidencia inicial: en las situaciones se observan pocas estrategias todavía para apoyar a otra persona en el trabajo. No describe a la persona: describe estas respuestas. Ayudan guiones breves para situaciones frecuentes, poder responder por escrito y tiempo para preparar la respuesta.",
            "entrevista": "Puedes mostrar que estás trabajando la escucha activa de forma consciente, con un ejemplo reciente de mejora.",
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
     'alto': {'explicacion': 'Evidencia sólida: en las situaciones se observan estrategias claras de '
                             'evaluación de evidencia: comparar fuentes y método, pedir los datos '
                             'originales, probar una afirmación en pequeño y no actuar sobre un rumor '
                             'sin aviso oficial. El esfuerzo de comprobación se ajusta al coste de '
                             'equivocarse.',
              'entrevista': "Puedes describir una afirmación que comprobaste antes de actuar y qué fuente usaste.",
              'fortaleza': 'aporta comprobación proporcional al riesgo: fuente, método y coste de '
                           'equivocarse.'},
     'medio': {'explicacion': 'Evidencia funcional: en las situaciones aparecen comprobaciones útiles, '
                              'aunque a veces se decide con un solo criterio o sin contrastar la '
                              'fuente. Ayudan criterios de decisión escritos (precio, plazo, calidad), '
                              'acceso a los datos originales y tiempo para una prueba pequeña antes de '
                              'cambios grandes.',
               'entrevista': "Puedes explicar cómo comparas dos proveedores o dos informes antes de recomendar uno."},
     'bajo': {'explicacion': 'Evidencia inicial: en las situaciones se observan pocas estrategias todavía '
                             'para distinguir hechos, interpretaciones y predicciones antes de actuar. '
                             'No describe a la persona: describe estas respuestas. Ayudan una lista '
                             'breve de comprobación (fuente, fecha, dato que falta), ejemplos de '
                             'afirmaciones sin apoyo y acordar qué decisiones exigen segunda fuente.',
              'entrevista': "Puedes mostrar la lista de comprobación que usas antes de dar por buena una información.",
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
     'alto': {'explicacion': 'Evidencia sólida: en las situaciones se observan estrategias claras de '
                             'coordinación: convertir una preocupación en datos de viabilidad, '
                             'repartir por experiencia confirmando la entrega, poner reglas escritas '
                             'ante un conflicto y decidir con criterio comunicado cuando el plazo '
                             'aprieta.',
              'entrevista': "Puedes describir una coordinación real: objetivo, reparto, seguimiento y cómo resolviste un bloqueo.",
              'fortaleza': 'aporta coordinación visible: objetivo, responsabilidades, seguimiento y '
                           'bloqueos tratados.'},
     'medio': {'explicacion': 'Evidencia funcional: en las situaciones aparecen estrategias de '
                              'coordinación útiles, aunque no siempre se define el resultado, se hace '
                              'seguimiento o se cierran los bloqueos. Ayudan objetivos y repartos por '
                              'escrito, una revisión intermedia acordada y un canal visible para '
                              'avisar de bloqueos.',
               'entrevista': "Puedes explicar cómo repartes tareas en un equipo pequeño y cómo compruebas el avance."},
     'bajo': {'explicacion': 'Evidencia inicial: en las situaciones se observan pocas estrategias todavía '
                             'para coordinar un grupo pequeño hacia un objetivo. No describe a la '
                             'persona: describe estas respuestas. Ayudan una plantilla de coordinación '
                             '(objetivo, reparto, revisión, bloqueos), grupos pequeños al empezar y '
                             'respaldo de la persona responsable en las decisiones con plazo corto.',
              'entrevista': "Puedes mostrar la plantilla que usarías para coordinar una tarea con dos o tres personas.",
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

# Grupo de cada competencia en el apartado «Perfil de competencias».
SKILL_CATEGORY = {
    "toma de decisiones": "Competencias cognitivas",
    "pensamiento analitico": "Competencias cognitivas",
    "creatividad": "Competencias cognitivas",
    "pensamiento critico": "Competencias cognitivas",
    "influencia social": "Competencias interpersonales y sociales",
    "empatia": "Competencias interpersonales y sociales",
    "liderazgo": "Competencias interpersonales y sociales",
    "curiosidad y aprendizaje": "Competencias intrapersonales y adaptativas",
    "resiliencia y flexibilidad": "Competencias intrapersonales y adaptativas",
    "autoconciencia": "Competencias intrapersonales y adaptativas",
}

CATEGORY_ORDER = [
    "Competencias cognitivas",
    "Competencias interpersonales y sociales",
    "Competencias intrapersonales y adaptativas",
    "Otras competencias evaluadas",
]


# Las 10 competencias se presentan solo con banda de evidencia
# (sólida 8-10, funcional 5-7, inicial 0-4 sobre 5 situaciones de 0-2),
# nunca con un número sobre 100 en el informe. No hay índice global
# que promedie competencias distintas: el resumen del conjunto
# cuenta bandas. La compatibilidad ATS del CV también va en banda.
EVIDENCE_BAND = {"alto": "Evidencia sólida", "medio": "Evidencia funcional", "bajo": "Evidencia inicial"}
_BAND_LABEL = {"alto": "evidencia sólida", "medio": "evidencia funcional", "bajo": "evidencia inicial"}

_GENERIC_ACTIONS = [
    "Practicar la competencia en situaciones reales o simuladas al menos una vez por semana.",
    "Pedir una opinión concreta sobre esta competencia a una persona de confianza o al equipo de Teamworkz.",
]


def _safe_score(value: Any) -> int:
    """Puntuación 0-100 a partir de cualquier valor; lo que no es un número vale 0."""
    try:
        number = float(value or 0)
    except (TypeError, ValueError):
        return 0
    if not math.isfinite(number):
        return 0
    return max(0, min(100, int(round(number))))


def _tier_key(score: int) -> str:
    # Banda de evidencia (score interno = evidencia 0-10 x 10).
    if score >= 80:
        return "alto"
    if score >= 50:
        return "medio"
    return "bajo"


def _puntuacion_global_tier(score: int) -> str:
    """Clasificación interna (70/45). No se muestra: solo decide «De entrada»
    o «Con autonomía» en los roles sugeridos, igual para todos ellos."""
    if score >= 70:
        return "alto"
    if score >= 45:
        return "medio"
    return "bajo"


def _band_counts(scores: List[int]) -> Dict[str, int]:
    counts = {"alto": 0, "medio": 0, "bajo": 0}
    for score in scores:
        counts[_tier_key(_safe_score(score))] += 1
    return counts


def _band_counts_text(scores: List[int]) -> str:
    """«evidencia sólida en 3 competencias, evidencia funcional en 5…»."""
    counts = _band_counts(scores)
    return ", ".join(
        f"{_BAND_LABEL[tier]} en {counts[tier]} {'competencia' if counts[tier] == 1 else 'competencias'}"
        for tier in ("alto", "medio", "bajo") if counts[tier]
    )


def _evidence_summary(scores: List[int]) -> str:
    """Resumen del conjunto contando bandas, sin promediar competencias."""
    if not scores:
        return ""
    return (
        "En el conjunto de actividades se observa " + _band_counts_text(scores) + ". "
        "Cada competencia se lee por separado: no se promedian entre sí ni se resumen en una sola nota."
    )


def _detect_languages(text: str, sections: Dict[str, List[str]]) -> List[str]:
    """Idiomas del CV. Se leen del apartado de idiomas; si no lo hay,
    solo cuentan los que van con su nivel («Inglés B2»), para que un
    apellido como Gallego o Alemán no pase por idioma."""
    lines = sections.get("languages")
    source = "\n".join(lines) if lines else (text or "")
    found: Dict[str, str] = {}
    for alias, canon in LANGUAGE_NAMES.items():
        if canon in found:
            continue
        m = re.search(rf"\b{re.escape(alias)}\b", source, re.IGNORECASE)
        if not m:
            continue
        # El nivel va después del idioma, dentro del mismo fragmento.
        tail = source[m.end(): m.end() + 40]
        stop = re.search(r"[,\n;.]", tail)
        level_m = LEVEL_PATTERN.search(tail[: stop.start()] if stop else tail)
        if not level_m and not lines:
            continue
        found[canon] = f"{canon} ({level_m.group(0).capitalize()})" if level_m else canon
    return list(found.values())[:6]


def _detect_tools(text: str) -> List[str]:
    found = [tool for tool in TOOL_KEYWORDS if re.search(rf"\b{re.escape(tool)}\b", text or "", re.IGNORECASE)]
    return found[:12]


def _lines_from_section(sections: Dict[str, List[str]], key: str, limit: int = 6) -> List[str]:
    return [line for line in sections.get(key) or [] if len(line) > 3][:limit]


# Frases por aspecto del CV. Las cifras internas sirven para calcular,
# no para enseñarlas. El nivel medio no añade frase.
CV_DIMENSION_NARRATIVE = {
    "formato": {
        "alto": "El documento tiene una estructura ordenada, con apartados bien diferenciados, lo que facilita una lectura rápida a quien selecciona personal.",
        "bajo": "El documento tiene pocos apartados con título claro, lo que dificulta una lectura rápida en un primer filtro de candidaturas.",
    },
    "claridad": {
        "alto": "La redacción es clara y directa, con frases o viñetas cortas que se leen de un vistazo.",
        "bajo": "La redacción tiende a frases largas. Partirlas en frases o viñetas cortas facilita la lectura en un primer filtro de candidaturas.",
    },
    "coherencia": {
        "alto": "Las fechas de la experiencia siguen un orden coherente y fácil de seguir.",
        "bajo": "Las fechas de la experiencia tienen saltos de orden que conviene revisar antes de enviar el CV.",
    },
    "info_clave": {
        "alto": "El documento cubre la información que se espera en un CV: datos de contacto, experiencia y formación.",
        "bajo": "Faltan datos que se esperan en un CV (contacto, formación o idiomas), lo que puede penalizar el primer filtro, automático o de una persona.",
    },
}
_COHERENCE_NOTES = {
    "sin_fechas": "No hemos encontrado fechas en tu experiencia. Añade el año de inicio y de fin de cada puesto para que se vea tu recorrido.",
    "sin_seccion": "No hemos encontrado un apartado de experiencia con su título. Un encabezado claro («Experiencia») ayuda a localizarla rápido.",
}

CV_SIN_TEXTO = {
    "sin_texto": True,
    "resumen": (
        "No hemos podido leer el texto de tu CV. Suele pasar cuando el PDF es una imagen escaneada o está "
        "protegido. Por eso este informe no valora tu CV: se basa en tus respuestas en las actividades y en "
        "tus preferencias."
    ),
    "experiencia": [],
    "formacion": [],
    "idiomas": [],
    "software": [],
    "valoraciones": {},
    "puntos_fuertes": [],
    "aspectos_mejorar": [
        "Guarda tu CV como PDF con texto seleccionable: en Word, Google Docs o LibreOffice, usa «Guardar como PDF» o «Exportar a PDF».",
        "Antes de enviarlo a una oferta, comprueba que puedes seleccionar y copiar el texto del PDF.",
        "Si solo tienes el CV en papel o en una foto, vuelve a escribirlo en un documento de texto.",
    ],
    "ats_explicacion": (
        "Los programas de selección automática (ATS) tampoco pueden leer un PDF sin texto: es probable que "
        "descarten el CV antes de que lo vea una persona."
    ),
}


def _stars_tier(stars: int) -> str:
    return "alto" if stars >= 4 else "medio" if stars == 3 else "bajo"


def _build_analisis_cv(cv: Dict[str, Any]) -> Dict[str, Any]:
    """Análisis del CV leído. Sin texto extraíble se dice y no se valora nada."""
    text = cv.get("text") or ""
    if not text:
        return copy.deepcopy(CV_SIN_TEXTO)
    sections = cv.get("sections") or {}
    valoraciones = {key: int(value) for key, value in (cv.get("stars") or {}).items()}
    reason = cv.get("coherence_reason")

    puntos_fuertes: List[str] = []
    aspectos_mejorar: List[str] = []
    for dim, narrative in CV_DIMENSION_NARRATIVE.items():
        if dim == "coherencia" and reason in _COHERENCE_NOTES:
            aspectos_mejorar.append(_COHERENCE_NOTES[reason])
            continue
        tier = _stars_tier(valoraciones.get(dim, 3))
        if tier == "alto":
            puntos_fuertes.append(narrative["alto"])
        elif tier == "bajo":
            aspectos_mejorar.append(narrative["bajo"])
    typos = cv.get("typos") or []
    if typos:
        aspectos_mejorar.append("Hay erratas que conviene corregir: " + "; ".join(typos) + ".")
    if not puntos_fuertes:
        puntos_fuertes.append("El CV recoge la información básica para un primer diagnóstico.")
    if not aspectos_mejorar:
        aspectos_mejorar.append(
            "El análisis automático no ha encontrado carencias claras. Aun así, una última lectura antes de enviarlo siempre ayuda."
        )

    # El resumen da la idea general; el detalle va en las listas.
    n_altos = sum(1 for v in valoraciones.values() if v >= 4)
    n_bajos = sum(1 for v in valoraciones.values() if v <= 2)
    if n_bajos >= 2:
        resumen = (
            "El CV tiene varios aspectos que conviene mejorar antes de enviarlo a procesos de selección. "
            "El detalle está a continuación."
        )
    elif n_bajos:
        resumen = (
            "El CV tiene puntos sólidos y algún aspecto que conviene corregir antes de enviarlo. "
            "El detalle está a continuación."
        )
    elif n_altos >= 3:
        resumen = "El CV tiene, en conjunto, una estructura sólida. El detalle de cada aspecto está a continuación."
    else:
        resumen = "El CV tiene una estructura correcta, sin aspectos especialmente débiles ni destacados."

    experiencia = _lines_from_section(sections, "experience") or [
        "No hemos encontrado un apartado de experiencia con su título en el documento."
    ]
    formacion = _lines_from_section(sections, "education") or [
        "No hemos encontrado un apartado de formación con su título en el documento."
    ]
    idiomas = _detect_languages(text, sections) or ["El documento no indica idiomas."]
    software = _detect_tools(text) or ["El documento no menciona herramientas o programas concretos."]

    scores = cv.get("scores") or {}
    ats_score = max(0, min(100, int(round(scores.get("formato", 60) * 0.4 + scores.get("info_clave", 60) * 0.6))))
    has_email = bool(cv.get("has_email"))
    if ats_score >= 75:
        ats_explicacion = (
            "El documento está bien preparado para un primer filtro automático (ATS): tiene los apartados y "
            "los datos de contacto que estos programas buscan."
        )
    elif ats_score >= 50:
        contacto_txt = "el contacto se detecta bien" if has_email else "no se detecta con claridad un correo de contacto"
        ats_explicacion = (
            f"El documento es legible para los filtros automáticos (ATS): {contacto_txt}. "
            "Reforzar los apartados que faltan mejoraría el resultado."
        )
    else:
        ats_explicacion = (
            "El documento puede quedarse fuera de un primer filtro automático (ATS): "
            + ("no se detecta un correo de contacto y " if not has_email else "")
            + "faltan apartados que estos programas buscan."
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
    """Respaldo para una competencia que no está en COMPETENCY_CONTENT."""
    low = nombre.lower()
    base = {
        "alto": f"Evidencia sólida: en las situaciones se observan estrategias claras en {low}. Ayuda mantener en el puesto los canales y apoyos que las hacen posibles.",
        "medio": f"Evidencia funcional: en las situaciones aparecen estrategias útiles en {low}, aunque no en todas las situaciones. Ayudan instrucciones por escrito y ejemplos completados.",
        "bajo": f"Evidencia inicial: en las situaciones se observan pocas estrategias todavía en {low}. No describe a la persona: describe estas respuestas. Ayudan ejemplos resueltos y una persona de referencia.",
    }[tier]
    return {
        "explicacion": base,
        "entrevista": f"Puedes preparar un ejemplo concreto de tu experiencia que muestre cómo aplicas {low} en la práctica.",
        "fortaleza": "aporta estrategias observables en las situaciones que conviene citar con un ejemplo real en procesos de selección.",
        "porque_afecta": f"sin apoyos, las tareas donde {low} se pone a prueba pueden quedar sin una vía clara; con ejemplos y canal de consulta, se sostienen mejor.",
        "acciones": [f"Buscar un curso corto o recurso gratuito centrado en {low}."] + _GENERIC_ACTIONS,
    }


# «Puesto en Empresa» en una línea de experiencia («Gerente en Asociación
# X, 2018-2021»), para anclar la sugerencia de entrevista en un dato real.
# Es conservador a propósito: la empresa debe empezar en mayúscula; si
# no encaja, no se usa nada.
_ROLE_AT_COMPANY_RE = re.compile(
    r"^([A-Za-zÁÉÍÓÚÜÑáéíóúüñ][\w\s/áéíóúüñÁÉÍÓÚÜÑ]{2,50}?)\s+en\s+"
    r"([A-ZÁÉÍÓÚÜÑ][\w\s.,&/áéíóúüñÁÉÍÓÚÜÑ]{1,50}?)(?:,\s*\d|\s*\(|$)"
)


def _extract_role_at_company(experiencia_lines: List[str]) -> str | None:
    for line in experiencia_lines or []:
        m = _ROLE_AT_COMPANY_RE.match(line.strip(" -•\t"))
        if m and m.group(1).strip() and m.group(2).strip():
            return f"tu etapa como {m.group(1).strip().lower()} en {m.group(2).strip()}"
    return None


_STAR_TIP = (
    "Cuenta el ejemplo con el método STAR (situación, tarea, acción y resultado) para que sea claro y concreto."
)


def _interview_tip(suggestion: str) -> str:
    suggestion = suggestion or "Puedes apoyar este resultado con un ejemplo concreto de tu experiencia."
    return f"{suggestion} {_STAR_TIP}"


def _band_meaning(band: str) -> str:
    return (
        f"{band} en las situaciones de esta competencia. El detalle y los apoyos están en el apartado "
        "«Perfil de competencias»."
    )


def _competency_actions(key: str, nombre: str) -> List[str]:
    """Apoyos concretos de la competencia (los mismos en cualquier banda)."""
    content = COMPETENCY_CONTENT.get(key) or {}
    return list((content.get("bajo") or {}).get("acciones") or _generic_competency_content(nombre, "bajo")["acciones"])


# Resumen en lectura fácil: frases cortas, una idea por frase y palabras
# corrientes. Sale de las mismas bandas que el resto del informe.
_EASY_SKILL = {
    "toma de decisiones": "Elegir qué hacer.",
    "pensamiento analitico": "Mirar los datos con orden.",
    "creatividad": "Buscar otra forma de hacer las cosas.",
    "pensamiento critico": "Comprobar si algo es verdad.",
    "influencia social": "Proponer ideas y llegar a acuerdos.",
    "empatia": "Entender y ayudar a otras personas.",
    "liderazgo": "Organizar a un grupo.",
    "curiosidad y aprendizaje": "Aprender cosas nuevas.",
    "resiliencia y flexibilidad": "Seguir adelante cuando algo cambia.",
    "autoconciencia": "Saber lo que necesitas.",
}


def _easy_line(skill: Dict[str, Any]) -> str:
    text = _EASY_SKILL.get(_normalize_key(skill["nombre"]))
    return f"{skill['nombre']}. {text}" if text else f"{skill['nombre']}."


def _easy_read(perfil: List[Dict[str, Any]], areas: List[str]) -> List[Dict[str, Any]]:
    skills = [c for group in perfil for c in group.get("competencias", [])]
    if not skills:
        return []
    ranked = sorted(skills, key=lambda c: c["puntuacion"], reverse=True)
    strong = [c for c in ranked if _tier_key(c["puntuacion"]) == "alto"][:3]
    practise = [c for c in reversed(ranked) if _tier_key(c["puntuacion"]) != "alto"][:2]
    blocks = [{
        "titulo": "Lo que se te da bien" if strong else "Donde mejor lo haces ahora",
        "frases": [_easy_line(c) for c in (strong or ranked[:1])],
    }]
    if practise:
        blocks.append({"titulo": "Lo que puedes practicar", "frases": [_easy_line(c) for c in practise]})
    search = f"Busca 2 ofertas de trabajo de {areas[0].lower()}." if areas else "Busca 2 ofertas de trabajo que te gusten."
    blocks.append({"titulo": "Qué puedes hacer esta semana", "frases": [
        "Lee tu currículum y corrige lo que falte.",
        search,
        "Pide ayuda a una persona de confianza o a Teamworkz.",
    ]})
    blocks.append({"titulo": "Recuerda", "frases": [
        "Este informe no es un examen.",
        "No dice lo que puedes o no puedes hacer.",
    ]})
    return blocks


def _build_competencias(soft_skills: List[Dict[str, Any]], experiencia_lines: List[str] | None = None) -> Dict[str, Any]:
    competencias = []
    for s in soft_skills:
        nombre = str(s.get("skill") or "Competencia").strip()
        key = _normalize_key(nombre)
        score = _safe_score(s.get("score"))
        # La banda mostrada y el texto salen de la misma clasificación.
        tier = _tier_key(score)
        content = COMPETENCY_CONTENT.get(key)
        tier_content = (content or {}).get(tier) or _generic_competency_content(nombre, tier)
        competencias.append({
            "nombre": nombre,
            "puntuacion": score,
            "nivel": EVIDENCE_BAND[tier],
            "explicacion": tier_content["explicacion"],
            "_key": key,
            "_tier": tier,
            "_categoria": SKILL_CATEGORY.get(key, "Otras competencias evaluadas"),
            "_que_mide": (content or {}).get("que_mide")
            or f"Capacidad evaluada con situaciones de trabajo de EvalúaTE relacionadas con {nombre.lower()}.",
            "_entrevista": tier_content.get("entrevista", ""),
            "_fortaleza": tier_content.get("fortaleza", ""),
            "_porque_afecta": tier_content.get("porque_afecta", ""),
        })

    by_category: Dict[str, list] = {}
    for c in competencias:
        by_category.setdefault(c["_categoria"], []).append(c)
    perfil_competencias = [
        {"categoria": cat, "competencias": [
            {k: c[k] for k in ("nombre", "puntuacion", "nivel", "explicacion")} for c in by_category[cat]
        ]}
        for cat in CATEGORY_ORDER if cat in by_category
    ]

    ranked = sorted(competencias, key=lambda c: c["puntuacion"], reverse=True)
    # Fortalezas y áreas de mejora salen de la banda de cada competencia.
    # Si ninguna está en la banda (perfil homogéneo), se muestra la mejor
    # o la peor relativa con un texto que no finge una banda que no tiene.
    fuertes = [c for c in ranked if c["_tier"] == "alto"][:2]
    debiles = sorted((c for c in ranked if c["_tier"] == "bajo"), key=lambda c: c["puntuacion"])[:2]

    # La sugerencia de entrevista de la mejor competencia se ancla en un
    # dato real del CV cuando se detecta con confianza.
    anchor = _extract_role_at_company(experiencia_lines or [])
    if ranked and anchor:
        ranked[0]["_entrevista"] = (
            f"Puedes anclar este resultado en {anchor}, con una situación concreta de esa etapa en la que "
            f"hayas demostrado {ranked[0]['nombre'].lower()}."
        )

    fortalezas_principales = [
        {
            "nombre": c["nombre"],
            "explicacion_practica": (
                f"Evidencia sólida en {c['nombre'].lower()}: "
                f"{c['_fortaleza'] or 'estrategias observables en las situaciones que conviene citar con un ejemplo real.'}"
            ),
        }
        for c in fuertes
    ]
    if not fuertes and ranked:
        c = ranked[0]
        fortalezas_principales.append({
            "nombre": c["nombre"],
            "explicacion_practica": (
                "Ninguna competencia alcanza todavía evidencia sólida. La evidencia comparativamente más clara "
                f"está en {c['nombre'].lower()} ({_BAND_LABEL[c['_tier']]}): es un buen punto de partida para "
                "seguir reforzándola con los apoyos de este informe."
            ),
        })

    areas_mejora = [
        {
            "nombre": c["nombre"],
            "porque_afecta": (
                f"Evidencia inicial en {c['nombre'].lower()}: "
                f"{(c['_porque_afecta'] or 'sin apoyos, estas situaciones pueden quedar sin una vía clara; con ajustes concretos se sostienen mejor').rstrip('.')}."
            ),
            "como_mejorar": "Apoyos y próximos pasos",
            "acciones_concretas": _competency_actions(c["_key"], c["nombre"]),
        }
        for c in debiles
    ]
    if not debiles and ranked:
        c = ranked[-1]
        if c["_tier"] == "alto":
            porque = (
                "Todas las competencias evaluadas muestran evidencia sólida, así que no hay un área débil. "
                f"Si quieres seguir reforzando alguna, {c['nombre'].lower()} es donde la evidencia es "
                "comparativamente menos amplia."
            )
        else:
            porque = (
                f"Ninguna competencia está en evidencia inicial. Dentro de un perfil equilibrado, "
                f"{c['nombre'].lower()} ({_BAND_LABEL[c['_tier']]}) es la comparativamente menos clara: "
                "no es motivo de alarma, y reforzarla ayuda a redondear el perfil."
            )
        areas_mejora.append({
            "nombre": c["nombre"],
            "porque_afecta": porque,
            "como_mejorar": "Sugerencias para seguir reforzando",
            "acciones_concretas": _competency_actions(c["_key"], c["nombre"]),
        })

    resultados_juegos = [
        {
            "juego": c["nombre"],
            "que_mide": c["_que_mide"],
            "resultado": c["nivel"],
            # No repite el párrafo de «Perfil de Competencias».
            "interpretacion": _band_meaning(c["nivel"]),
            "aplicacion_entrevista": _interview_tip(c["_entrevista"]),
        }
        for c in competencias
    ]

    return {
        "perfil_competencias": perfil_competencias,
        "fortalezas_principales": fortalezas_principales,
        "areas_mejora": areas_mejora,
        "resultados_juegos": resultados_juegos,
    }


# Palabras que no distinguen un trabajo de otro.
_GENERIC_JOB_WORDS = {
    "trabajo", "trabajar", "puesto", "sector", "area", "como", "gustaria", "quiero", "persona",
    "auxiliar", "ayudante", "tecnico", "tecnica", "especialista", "profesional", "oficial",
    "servicio", "servicios", "para", "con", "del", "las", "los", "una", "uno", "que", "por",
}


def _job_in_cv(area: str, cv: Dict[str, Any]) -> str | None:
    """Dónde aparece en el CV el trabajo que la persona quiere.

    "formacion", "experiencia" o "" (en ningún sitio). None si no se
    puede comprobar. Compara el comienzo de las palabras, así que
    «maquilladora» encuentra «maquillaje»; el perfil u objetivo no
    cuenta, porque decir lo que se busca no es haberlo estudiado.
    """
    words = [w for w in re.findall(r"[a-z0-9]+", _normalize_key(area))
             if len(w) >= 3 and w not in _GENERIC_JOB_WORDS]
    if not words or not cv.get("text"):
        return None
    patterns = [re.compile(rf"\b{w[:5]}" if len(w) >= 5 else rf"\b{w}\b") for w in words]

    def found(*keys: str) -> bool:
        text = _normalize_key(" ".join(line for k in keys for line in (cv.get("sections") or {}).get(k) or []))
        return any(p.search(text) for p in patterns)

    if found("education", "certs"):
        return "formacion"
    if found("experience"):
        return "experiencia"
    # Sin apartados reconocibles no se sabe qué es cada cosa: se mira todo.
    sections = cv.get("sections") or {}
    if not (sections.get("education") or sections.get("experience") or sections.get("certs")):
        if any(p.search(_normalize_key(cv["text"])) for p in patterns):
            return None
    return ""


def _training_resource(area: str) -> Dict[str, str]:
    return {
        "nombre": f"Formación para trabajar de {area}",
        "tipo": "Formación habilitante",
        "descripcion": (
            f"Busca «{area}» en los cursos y certificados profesionales del SEPE (sepe.es) y en la "
            "Formación Profesional (todofp.es). Antes de apuntarte, mira en 2 o 3 ofertas de trabajo qué "
            "curso o título piden, y pregunta a Teamworkz cuál te encaja."
        ),
    }


def _build_accion(job_prefs: Dict[str, Any], puntuacion_global: int, scores: List[int],
                  top_fortaleza: str = "", has_cv: bool = False, cv_unreadable: bool = False,
                  job_in_cv: str | None = None) -> Dict[str, Any]:
    areas = [a.strip() for a in (job_prefs.get("areas") or []) if isinstance(a, str) and a.strip()] \
        if isinstance(job_prefs.get("areas"), list) else []
    areas = areas or ["tu área profesional de interés"]
    needs = [n.strip() for n in job_prefs.get("needs") or [] if isinstance(n, str) and n.strip()] \
        if isinstance(job_prefs.get("needs"), list) else []
    work_mode = str(job_prefs.get("workMode") or job_prefs.get("work_mode") or "").strip().lower()

    # Si se pide «remoto» para un oficio que solo se ejerce en persona,
    # el informe lo señala y propone alternativas en vez de repetirlo.
    wants_remote = work_mode.startswith("remot")
    conflict_areas = [a for a in areas if wants_remote and _requires_on_site_presence(a)]
    coherencia_notas: List[str] = []

    entornos_ideales: List[str] = []
    if conflict_areas:
        area_txt = " y ".join(conflict_areas)
        aviso = (
            f"Aviso: {area_txt} requiere presencia física (trato directo con clientes o pacientes, "
            "manipulación de materiales o herramientas, uso de instalaciones concretas). El teletrabajo "
            "completo no es viable en la gran mayoría de sus puestos, aunque lo hayas indicado como "
            "preferencia. Por eso el informe ajusta la modalidad a presencial (o híbrida solo para tareas "
            "administrativas) y te propone alternativas en remoto dentro del mismo sector."
        )
        entornos_ideales.append(aviso)
        entornos_ideales.append(f"Puestos presenciales dentro de {areas[0]}, en un centro de trabajo físico.")
        coherencia_notas.append(aviso)
    else:
        entornos_ideales.append(f"Puestos dentro de {areas[0]}, en línea con el interés que has indicado.")
        entornos_ideales.append(
            WORK_MODE_TEXT.get(work_mode, "un entorno de trabajo flexible que se pueda adaptar según necesidad").capitalize() + "."
        )
    if needs:
        entornos_ideales.append("Entornos que contemplen: " + "; ".join(needs[:3]) + ".")
    entornos_ideales.append(
        "Equipos con procesos claros, comentarios frecuentes sobre tu trabajo y acompañamiento durante la incorporación."
    )

    nivel = "Con autonomía" if scores and _puntuacion_global_tier(puntuacion_global) == "alto" else "De entrada"
    encaje_nivel = (
        "Es un punto de partida razonable para puestos de entrada en este ámbito."
        if nivel == "De entrada" else
        "Encaja con puestos que piden cierta autonomía en este ámbito, no solo de entrada."
    )
    roles_recomendados = []
    for area in areas[:2]:
        on_site_only = wants_remote and _requires_on_site_presence(area)
        modalidad = "Presencial" if on_site_only else (work_mode.capitalize() if work_mode else "A definir según la oferta")
        por_que_encaja = (
            f"Has indicado interés en {area}. {encaje_nivel} "
            "Las bandas de evidencia de tus actividades se detallan competencia a competencia en este informe."
        )
        if on_site_only:
            por_que_encaja += (
                f" Has indicado que prefieres trabajar en remoto, pero {area.lower()} requiere presencia física "
                "en la mayoría de sus puestos; por eso la modalidad figura como presencial."
            )
        roles_recomendados.append({
            "titulo": f"Especialista en {area}" if nivel == "Con autonomía" else f"Auxiliar en {area}",
            "nivel": nivel,
            "modalidad": modalidad,
            "por_que_encaja": por_que_encaja,
            # La demanda es un hecho del mercado, no de la persona. Sin
            # datos reales de mercado se usa un valor neutro.
            "demanda_laboral": "MEDIA",
        })

    pivot: Dict[str, Any] | None = None
    if conflict_areas:
        pivot_area = conflict_areas[0]
        pivot = _pivot_family(pivot_area)
        for titulo, motivo in pivot["roles"]:
            roles_recomendados.append({
                "titulo": titulo,
                "nivel": nivel,
                "modalidad": "Remoto",
                "por_que_encaja": (
                    f"Como el trabajo en remoto no es viable en {pivot_area.lower()}, esta alternativa te permite mantener el objetivo de trabajar en remoto "
                    f"{motivo}"
                ),
                # Fija: la atención al cliente y la gestión de tienda
                # online en remoto tienen demanda real, sea cual sea la persona.
                "demanda_laboral": "MEDIA-ALTA",
            })

    if has_cv:
        primer_paso = "Actualizar el CV con los puntos fuertes y las mejoras que señala este informe."
    elif cv_unreadable:
        primer_paso = "Guardar de nuevo el CV como PDF con texto seleccionable, para que lo puedan leer personas y programas."
    else:
        primer_paso = "Preparar un CV de una o dos páginas con tu experiencia, tu formación y tus datos de contacto."
    dias_30 = [
        primer_paso,
        f"Enviar candidaturas a ofertas relacionadas con {areas[0]}, entre 3 y 5 por semana.",
        "Preparar una presentación de 2 o 3 minutos para entrevistas, apoyada en los resultados de este informe.",
    ]
    dias_60 = [
        "Completar una formación corta o una certificación gratuita relacionada con las áreas de mejora de este informe.",
        "Actualizar el perfil de LinkedIn (o el portfolio, según el sector) con tu experiencia y tus competencias.",
        "Contactar con la red de Teamworkz y con otras entidades de intermediación laboral especializadas.",
    ]
    dias_90 = [
        "Hacer al menos un simulacro de entrevista y pedir opinión a otra persona.",
        "Revisar y ajustar la estrategia de búsqueda según los resultados obtenidos hasta el momento.",
        "Anotar lo aprendido en el proceso en un documento de seguimiento personal.",
    ]

    estrategia_busqueda = [
        f"Priorizar portales y empresas especializadas en {areas[0]} y en empleo inclusivo o con apoyo.",
        "Contar tu objetivo laboral, de forma clara, a tu red de contactos personal y profesional.",
        "Llevar un registro de cada candidatura (fecha, empresa, estado) para no perder oportunidades.",
        ("Adaptar el CV y la carta de presentación" if has_cv or cv_unreadable else "Adaptar la candidatura")
        + " a cada oferta, destacando las competencias con evidencia más sólida.",
        "Participar en ferias de empleo, jornadas de intermediación laboral o eventos del sector.",
    ]

    herramientas_recomendadas = [
        {"nombre": "LinkedIn", "para_que_sirve": "Visibilidad profesional, red de contactos y acceso a ofertas del sector."},
        {"nombre": "Portales de empleo especializados", "para_que_sirve": "Búsqueda activa y envío de candidaturas a ofertas del área de interés."},
        {"nombre": "Canva", "para_que_sirve": "Diseñar un CV claro y profesional sin conocimientos de diseño."},
    ]
    if pivot:
        herramientas_recomendadas = [
            {"nombre": nombre, "para_que_sirve": desc} for nombre, desc in pivot["tools"]
        ] + herramientas_recomendadas

    recomendaciones_personalizadas = [
        f"Centrar la búsqueda inicial en {areas[0]}, el área que has indicado.",
        "Apoyarte en las fortalezas de este informe al preparar entrevistas.",
        "Trabajar poco a poco las áreas de mejora señaladas en este informe.",
        "Mantener el CV al día con logros concretos y medibles." if has_cv or cv_unreadable
        else "Anotar tus logros concretos y medibles para tenerlos a mano en candidaturas y entrevistas.",
        "Pedir apoyo a Teamworkz o a otras entidades de intermediación si la búsqueda se estanca más de 4 a 6 semanas.",
    ]
    if conflict_areas:
        recomendaciones_personalizadas.insert(
            0,
            f"Revisar la preferencia de trabajo remoto para {conflict_areas[0]}: casi todos los puestos de este "
            "sector exigen presencia física, así que conviene abrirse a presencial o híbrido para no descartar "
            "oportunidades reales.",
        )

    # Recursos con nombre y plataforma reales, sin inventar cursos ni
    # direcciones que no se puedan comprobar.
    if pivot:
        recursos_adicionales = [{
            "nombre": "Formación en atención al cliente digital y venta online (Coursera, edX o Google Actívate)",
            "tipo": "Formación habilitante",
            "descripcion": (
                f"Refuerza lo necesario para la alternativa en remoto propuesta en {areas[0].lower()}: atención "
                "al cliente, venta consultiva y herramientas digitales. Coursera (coursera.org), edX (edx.org) y "
                "Google Actívate (activate.withgoogle.com) ofrecen formación gratuita con certificado."
            ),
        }]
    else:
        recursos_adicionales = [{
            "nombre": f"Formación digital gratuita aplicable a {areas[0]} (Google Actívate y Coursera)",
            "tipo": "Formación habilitante",
            "descripcion": (
                "Google Actívate (activate.withgoogle.com) y Coursera (coursera.org) ofrecen formación online "
                f"gratuita con certificado en habilidades digitales aplicables a {areas[0].lower()}."
            ),
        }]
    recursos_adicionales.append({
        "nombre": "Orientación laboral y bolsa de empleo de Fundación ONCE / Fundación Universia",
        "tipo": "Formación complementaria",
        "descripcion": (
            "Fundación ONCE (fundaciononce.es) y Fundación Universia (fundacionuniversia.net) ofrecen orientación "
            "laboral gratuita y una bolsa de empleo específica para personas con discapacidad."
        ),
    })
    recursos_adicionales.append({
        "nombre": "Simulacro de entrevista con el SEPE o con Teamworkz",
        "tipo": "Práctica de una habilidad",
        "descripcion": (
            "El Servicio Público de Empleo Estatal (sepe.es) y el equipo de Teamworkz ofrecen orientación "
            "laboral y simulacros de entrevista gratuitos, útiles para convertir los resultados de este informe "
            "en argumentos para un proceso de selección."
        ),
    })

    # El trabajo deseado frente a lo que cuenta el CV. Sin CV legible no
    # se afirma nada sobre él, pero la formación se propone igual.
    if job_prefs.get("areas") and job_in_cv != "formacion":
        area = areas[0]
        recursos_adicionales.insert(0, _training_resource(area))
        si_falta = "" if job_in_cv == "" else "Si todavía no tienes formación en ello, "
        paso = f"apuntarte a una formación para trabajar de {area} (está en los recursos de este informe)."
        dias_60[0] = si_falta + paso if si_falta else paso[:1].upper() + paso[1:]
        if job_in_cv == "":
            aviso = f"En tu CV no hemos encontrado formación ni experiencia relacionada con «{area}»."
            roles_recomendados[0]["por_que_encaja"] += f" {aviso} Muchas ofertas las piden."
            recomendaciones_personalizadas.insert(0, f"{aviso} Empieza por formarte en ello.")
        elif job_in_cv == "experiencia":
            recomendaciones_personalizadas.insert(
                0, f"Tu CV muestra experiencia relacionada con «{area}», pero no formación. Un curso o certificado la respalda."
            )

    # El cierre describe el conjunto contando bandas, igual que el resto
    # del informe; sin actividades hechas, lo dice.
    if scores:
        conjunto = f"En conjunto, tus respuestas muestran {_band_counts_text(scores)}, leídas competencia a competencia sin promediarlas."
    else:
        conjunto = "Todavía no hay actividades completadas, así que este informe no describe competencias."
    apoyo = (
        f"apoyándote en la evidencia sólida en {top_fortaleza.lower()}" if top_fortaleza
        else "apoyándote en las competencias con evidencia más clara"
    )
    fuentes = (["tus respuestas en las actividades"] if scores else []) + ["tus preferencias"] + (
        ["un análisis automático de tu CV"] if has_cv else []
    )
    origen = fuentes[0] if len(fuentes) == 1 else ", ".join(fuentes[:-1]) + " y " + fuentes[-1]
    cierre = f"Este informe se ha generado de forma automática, sin IA generativa, a partir de {origen}."
    if pivot:
        mensaje_final = (
            f"Trabajar en {conflict_areas[0].lower()} en remoto no encaja con la forma en que se ejerce hoy ese "
            f"oficio. Aun así, tienes una alternativa concreta: {apoyo}, puedes orientarte a puestos de "
            "asesoramiento, atención al cliente o gestión online dentro del mismo sector. "
            f"{conjunto} {cierre}"
        )
    elif scores:
        mensaje_final = (
            f"{conjunto} Úsalo como punto de partida: {apoyo}, tienes argumentos para tus candidaturas, y con "
            "los apoyos señalados puedes ampliar la evidencia en el resto de competencias. La empleabilidad es "
            f"un proceso, no un veredicto único. {cierre}"
        )
    else:
        mensaje_final = (
            f"{conjunto} Cuando completes las actividades, el informe incluirá tus bandas de evidencia y los "
            f"apoyos recomendados. La empleabilidad es un proceso, no un veredicto único. {cierre}"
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
    pdf_bytes: bytes | None,
    games_data: Dict[str, Any],
    prefs_data: Dict[str, Any],
    employability_score: int,
    candidate_name: str = "Persona candidata",
) -> Dict[str, Any]:
    """Informe completo con reglas fijas. No depende de servicios externos.

    El CV es opcional: con `pdf_bytes=None` el informe sale con
    `analisis_cv: None` y sin frases sobre el CV. Con un PDF sin texto
    extraíble, `analisis_cv` lleva `sin_texto: True` y no valora nada.
    """
    has_cv_file = pdf_bytes is not None
    cv: Dict[str, Any] = {"text": "", "sections": {}}
    if pdf_bytes:
        try:
            try:
                from backend.cv_structure_analyzer import analyze_cv, find_linkedin
            except ImportError:
                from cv_structure_analyzer import analyze_cv, find_linkedin
            cv = analyze_cv(pdf_bytes)
        except Exception as exc:
            logger.warning("No se pudo analizar el CV: %s", type(exc).__name__)
    has_cv_text = bool(cv.get("text"))

    job_prefs = prefs_data if isinstance(prefs_data, dict) else {}
    soft_skills_raw = games_data.get("softSkills") if isinstance(games_data, dict) else None
    # Sin actividades hechas no se inventa ninguna competencia.
    soft_skills = [s for s in (soft_skills_raw if isinstance(soft_skills_raw, list) else [])
                   if isinstance(s, dict) and s.get("skill")]

    # La identidad del informe es la del registro. El contacto que
    # aparezca en el CV nunca la sustituye.
    datos_personales = {
        "Nombre": str(candidate_name or "").strip() or "Persona candidata",
        "Email": str(job_prefs.get("email") or "").strip() or "No especificado",
    }
    optional = {
        "Ubicacion": job_prefs.get("location"),
        "Telefono": job_prefs.get("whatsapp") or job_prefs.get("phone"),
        "LinkedIn": find_linkedin(cv["text"]) if has_cv_text else "",
    }
    datos_personales.update({k: str(v).strip() for k, v in optional.items() if v and str(v).strip()})

    analisis_cv = _build_analisis_cv(cv) if has_cv_file else None
    experiencia_lines = _lines_from_section(cv.get("sections") or {}, "experience") if has_cv_text else []
    competencias_info = _build_competencias(soft_skills, experiencia_lines=experiencia_lines)

    puntuacion_global = _safe_score(employability_score)
    ranked_skills = sorted(
        ({"nombre": str(s.get("skill") or "").strip(), "puntuacion": _safe_score(s.get("score"))} for s in soft_skills),
        key=lambda c: c["puntuacion"], reverse=True,
    )
    scores = [c["puntuacion"] for c in ranked_skills]
    top_skill = ranked_skills[0] if ranked_skills else None
    weakest_skill = ranked_skills[-1] if len(ranked_skills) > 1 else None
    # «La más alta» no basta: solo es una fortaleza si está en evidencia
    # sólida, y «la más baja» solo preocupa si está en evidencia inicial.
    top_is_strength = bool(top_skill) and _tier_key(top_skill["puntuacion"]) == "alto"
    weakest_is_concern = bool(weakest_skill) and _tier_key(weakest_skill["puntuacion"]) == "bajo"

    wanted = [a.strip() for a in (job_prefs.get("areas") or []) if isinstance(a, str) and a.strip()] \
        if isinstance(job_prefs.get("areas"), list) else []
    job_in_cv = _job_in_cv(wanted[0], cv) if wanted else None
    accion = _build_accion(
        job_prefs, puntuacion_global, scores,
        top_fortaleza=top_skill["nombre"] if top_is_strength else "",
        has_cv=has_cv_text, cv_unreadable=has_cv_file and not has_cv_text,
        job_in_cv=job_in_cv,
    )
    if analisis_cv is not None and job_in_cv == "":
        analisis_cv["aspectos_mejorar"].insert(0, (
            f"El CV no muestra formación ni experiencia relacionada con «{wanted[0]}», el trabajo que quieres. "
            "Si las tienes, añádelas con esas palabras."
        ))
    coherencia_notas = accion.pop("coherencia_notas", [])

    # Resumen por bandas, sin índice global que promedie competencias.
    interpretacion_parts = [_evidence_summary(scores)]
    if not scores:
        interpretacion_parts.append("Todavía no hay actividades completadas, así que este informe no describe competencias.")
    if coherencia_notas:
        interpretacion_parts.append(
            "Ten en cuenta que la modalidad de trabajo que has indicado no encaja con el oficio elegido: "
            "se explica en el resumen y el informe lo corrige."
        )
    if top_is_strength and weakest_is_concern:
        interpretacion_parts.append(
            f"La evidencia sólida en {top_skill['nombre'].lower()} es el punto de apoyo más claro para tu "
            f"búsqueda, mientras que en {weakest_skill['nombre'].lower()} la evidencia es inicial y conviene "
            "trabajarla con los apoyos de este informe."
        )
    elif top_is_strength:
        interpretacion_parts.append(
            f"La evidencia sólida en {top_skill['nombre'].lower()} es el punto de apoyo más claro para tu búsqueda."
        )
    elif weakest_is_concern:
        interpretacion_parts.append(
            f"En {weakest_skill['nombre'].lower()} la evidencia es inicial: es donde los apoyos de este "
            "informe pueden aportar más."
        )
    elif top_skill:
        interpretacion_parts.append(
            "Ninguna competencia alcanza todavía evidencia sólida: la evidencia comparativamente más clara está en "
            f"{top_skill['nombre'].lower()}, un punto de partida razonable sobre el que seguir construyendo."
        )
    if scores:
        interpretacion_parts.append(
            "Es una orientación basada en tus respuestas en las actividades, no un veredicto sobre tu "
            "empleabilidad ni una medición psicométrica."
        )
    interpretacion_global = " ".join(p for p in interpretacion_parts if p)

    fuentes = (["la lectura automática de tu CV"] if has_cv_text else []) + (
        ["tus respuestas en las actividades de EvalúaTE"] if scores else []
    ) + ["tus preferencias laborales"]
    combinado = fuentes[0] if len(fuentes) == 1 else ", ".join(fuentes[:-1]) + " y " + fuentes[-1]
    resumen_ejecutivo = (
        f"Informe de {datos_personales['Nombre']}, generado de forma automática con reglas fijas (sin IA "
        f"generativa) a partir de {combinado}."
    )
    extra_bits = []
    detected_tools = _detect_tools(cv["text"]) if has_cv_text else []
    if detected_tools:
        extra_bits.append(f"en el CV aparecen herramientas como {', '.join(detected_tools[:3])}")
    if top_skill:
        if top_is_strength:
            extra_bits.append(f"en las actividades se observa evidencia sólida en {top_skill['nombre'].lower()}")
        else:
            extra_bits.append(
                f"en las actividades la evidencia comparativamente más clara está en {top_skill['nombre'].lower()}"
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
        "en_pocas_palabras": _easy_read(
            competencias_info["perfil_competencias"],
            [a.strip() for a in (job_prefs.get("areas") or []) if isinstance(a, str) and a.strip()],
        ),
        "generado_sin_ia": True,
    }
    # Mismo acabado que un informe guardado: solo bandas.
    return apply_evidence_bands(report)


# Frases de versiones antiguas del informe que no deben reaparecer al
# mostrar o exportar un informe ya guardado.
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


def ats_band(score: Any) -> str:
    """Compatibilidad ATS del CV en banda, sin porcentaje."""
    value = _safe_score(score)
    if value >= 75:
        return "Compatibilidad alta"
    if value >= 50:
        return "Compatibilidad funcional"
    return "Compatibilidad a reforzar"


def _strip_scores(text: str) -> str:
    # Repeticiones acotadas: el texto puede venir de un informe guardado
    # y una expresión sin tope tarda de más con cadenas hechas a propósito.
    n, s = r"\d{1,3}", r"[ \t]{0,2}"
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(rf"[ \t]?\({n}{s}/{s}100\)", "", text)
    text = re.sub(rf"un resultado de {n}{s}/{s}100", "la evidencia observada", text)
    text = re.sub(rf"resultado destacado \({n}{s}/{s}100\)", "evidencia sólida", text)
    text = re.sub(rf"La puntuación de {n}{s}/{s}100 en", "La evidencia inicial en", text)
    text = re.sub(rf"puntuación global de empleabilidad de {n}{s}/{s}100", "evidencia observada en las actividades", text)
    text = re.sub(rf"puntuación global de {n}{s}/{s}100", "evidencia observada en las actividades", text)
    text = re.sub(rf"{n}{s}/{s}100", "", text)
    text = re.sub(rf"{n} de 100\b", "la banda de evidencia", text)
    text = re.sub(r"de nivel (medio|alto|bajo) en esta dimensión", "en esta dimensión", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(r"[ \t]([.,;:])", r"\1", text)
    return text.strip()


def _clean_text(text: Any) -> Any:
    """Sin «NN/100» y sin frases antiguas (se retiran las frases que
    las contienen; el resto del texto se conserva)."""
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


# Rótulos de versiones antiguas: la web y el PDF ya ponen los suyos.
_LEGACY_LABEL_RE = re.compile(
    r"^(?:Transferencia a Entrevista|Qué significa|DIMENSIÓN|Justificación de encaje temporal):\s*", re.IGNORECASE
)


def _strip_label(text: Any) -> Any:
    if not isinstance(text, str):
        return text
    stripped = _LEGACY_LABEL_RE.sub("", text)
    return stripped[:1].upper() + stripped[1:] if stripped != text else text


def _skill_key_from_name(nombre: str) -> str:
    nombre = _GAME_ID_NAMES.get(str(nombre or "").strip(), str(nombre or ""))
    return re.sub(r"\s+sobresaliente$", "", _normalize_key(nombre))


def _dicts(value: Any) -> List[Dict[str, Any]]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def apply_evidence_bands(report: Dict[str, Any]) -> Dict[str, Any]:
    """Deja el informe solo con bandas de evidencia.

    Se aplica al generar y también al exportar un informe ya guardado:
    pone la banda y el texto vigente en cada competencia, limpia
    «NN/100» y frases de versiones antiguas, y deja la compatibilidad
    ATS en banda. Las fortalezas y las áreas de mejora solo se
    reescriben cuando la competencia está en la banda que les
    corresponde (sólida e inicial); en otro caso conservan su texto.
    `puntuacion_global` se mantiene como dato interno; nunca se muestra.
    """
    if not isinstance(report, dict):
        return report
    scores: Dict[str, int] = {}
    names: Dict[str, str] = {}
    for grupo in _dicts(report.get("perfil_competencias")):
        for comp in _dicts(grupo.get("competencias")):
            nombre = str(comp.get("nombre") or "")
            key = _skill_key_from_name(nombre)
            score = _safe_score(comp.get("puntuacion"))
            scores[key] = score
            names[key] = nombre
            tier = _tier_key(score)
            comp["nivel"] = EVIDENCE_BAND[tier]
            content = COMPETENCY_CONTENT.get(key)
            comp["explicacion"] = content[tier]["explicacion"] if content else _clean_text(comp.get("explicacion", ""))

    def _content_for(nombre: Any):
        key = _skill_key_from_name(str(nombre or ""))
        return key, COMPETENCY_CONTENT.get(key), scores.get(key)

    for f in _dicts(report.get("fortalezas_principales")):
        f["nombre"] = re.sub(r"[ \t]{1,3}SOBRESALIENTE$", "", str(f.get("nombre") or "")[:200], flags=re.IGNORECASE)
        key, content, score = _content_for(f["nombre"])
        if content and score is not None and _tier_key(score) == "alto":
            nombre = names.get(key, f["nombre"].title())
            f["explicacion_practica"] = (
                f"Evidencia sólida en {nombre.lower()}: "
                f"{content['alto'].get('fortaleza') or content['alto']['explicacion']}"
            )
        else:
            f["explicacion_practica"] = _clean_text(f.get("explicacion_practica", ""))

    for m in _dicts(report.get("areas_mejora")):
        m["nombre"] = re.sub(r"[ \t]{1,3}SOBRESALIENTE$", "", str(m.get("nombre") or "")[:200], flags=re.IGNORECASE)
        key, content, score = _content_for(m["nombre"])
        if content and score is not None and _tier_key(score) == "bajo":
            nombre = names.get(key, m["nombre"].title())
            m["porque_afecta"] = f"Evidencia inicial en {nombre.lower()}: {content['bajo']['porque_afecta']}"
            m["acciones_concretas"] = list(content["bajo"]["acciones"])
            m["como_mejorar"] = "Apoyos y próximos pasos"
        else:
            m["porque_afecta"] = _clean_text(m.get("porque_afecta", ""))
            m["como_mejorar"] = _clean_text(m.get("como_mejorar", ""))
        acciones = m.get("acciones_concretas")
        if isinstance(acciones, list):
            m["acciones_concretas"] = [
                limpia for limpia in (_clean_text(a) for a in acciones)
                if not isinstance(limpia, str) or limpia
            ]

    for j in _dicts(report.get("resultados_juegos")):
        key, content, score = _content_for(j.get("juego"))
        if content and score is not None:
            tier = _tier_key(score)
            j["juego"] = names.get(key, j.get("juego"))
            j["que_mide"] = content["que_mide"]
            j["resultado"] = EVIDENCE_BAND[tier]
            j["interpretacion"] = _band_meaning(EVIDENCE_BAND[tier])
            entrevista = _strip_label(_clean_text(j.get("aplicacion_entrevista", "")))
            if not isinstance(entrevista, str) or not entrevista or \
                    any(p in str(j.get("aplicacion_entrevista") or "").lower() for p in _BIASED_PHRASES):
                entrevista = _interview_tip(content[tier].get("entrevista", ""))
            j["aplicacion_entrevista"] = entrevista
        else:
            for field in ("resultado", "interpretacion", "que_mide", "aplicacion_entrevista"):
                j[field] = _strip_label(_clean_text(j.get(field, "")))

    # Sin índice global en los textos: resumen por recuento de bandas.
    summary = _evidence_summary([scores[k] for k in scores if k in COMPETENCY_CONTENT])
    if summary:
        report["resumen_evidencia"] = summary
        original = str(report.get("interpretacion_global") or "")
        interpretacion = _clean_text(original)
        antigua = any(p in original.lower() for p in
                      ("puntuación global", "nota global", "índice global", "indice global", "/100"))
        if antigua or not interpretacion:
            interpretacion = (
                summary + " Es una orientación basada en tus respuestas en las actividades, "
                "no un veredicto sobre tu empleabilidad ni una medición psicométrica."
            )
        report["interpretacion_global"] = interpretacion

    # ATS en banda (el número queda solo como dato interno).
    cv = report.get("analisis_cv")
    if isinstance(cv, dict) and cv.get("ats_compatibilidad") is not None:
        cv["ats_banda"] = ats_band(cv.get("ats_compatibilidad"))
        explicacion = _clean_text(cv.get("ats_explicacion", ""))
        if isinstance(explicacion, str):
            explicacion = re.sub(r" (?:del|de un|de) \d{1,3} ?%", "", explicacion)
            explicacion = re.sub(r"\d{1,3} ?%", "", explicacion).strip()
        cv["ats_explicacion"] = explicacion

    for rol in _dicts(report.get("roles_recomendados")):
        rol["por_que_encaja"] = _strip_label(rol.get("por_que_encaja", ""))

    # Limpieza final del resto de secciones.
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
