"""Informe de empleabilidad con reglas fijas (backend/deterministic_report.py):
se genera siempre, sin red ni claves, y con textos coherentes con cada banda."""
from io import BytesIO

from reportlab.pdfgen import canvas

from backend.deterministic_report import generate_deterministic_report

REQUIRED_TOP_LEVEL_FIELDS = [
    "datos_personales", "resumen_ejecutivo", "puntuacion_global", "interpretacion_global",
    "analisis_cv", "perfil_competencias", "fortalezas_principales", "areas_mejora",
    "resultados_juegos", "entornos_ideales", "roles_recomendados", "plan_accion",
    "estrategia_busqueda", "herramientas_recomendadas", "recomendaciones_personalizadas",
    "recursos_adicionales", "mensaje_final",
]


def _build_sample_pdf() -> bytes:
    buf = BytesIO()
    c = canvas.Canvas(buf)
    lines = [
        "Juan Perez Garcia",
        "juan.perez@example.com",
        "+34 600 123 456",
        "linkedin.com/in/juanperez",
        "",
        "PERFIL",
        "Profesional con experiencia en atencion al cliente y logistica.",
        "",
        "EXPERIENCIA",
        "- Mozo de almacen en LogiSA, 2019-2022",
        "- Atencion al cliente en TiendaXYZ, 2022-2024",
        "",
        "EDUCACION",
        "- Grado Medio en Gestion Administrativa, 2018",
        "",
        "IDIOMAS",
        "Ingles B2, Frances basico",
        "",
        "HABILIDADES",
        "Excel, Word, SAP, Photoshop",
    ]
    y = 800
    for ln in lines:
        c.drawString(50, y, ln)
        y -= 18
    c.save()
    return buf.getvalue()


def _sample_games_data():
    return {
        "softSkills": [
            {"skill": "Toma de decisiones", "score": 85, "level": "Alto", "confidence": 0.9},
            {"skill": "Pensamiento analitico", "score": 40, "level": "Bajo", "confidence": 0.8},
            {"skill": "Comunicacion", "score": 65, "level": "Medio", "confidence": 0.7},
        ],
        "completedGames": ["decision-making", "analytical-thinking"],
    }


def _sample_prefs_data():
    return {
        "areas": ["Logistica", "Atencion al cliente"],
        "needs": ["Entorno tranquilo"],
        "workMode": "presencial",
        "willingToRelocate": False,
        "hasDisabilityCert": True,
        "email": "juan.perez@example.com",
        "whatsapp": "+34600123456",
    }


def test_generates_all_required_fields_with_a_real_pdf():
    report = generate_deterministic_report(
        pdf_bytes=_build_sample_pdf(),
        games_data=_sample_games_data(),
        prefs_data=_sample_prefs_data(),
        employability_score=72,
        candidate_name="Juan Perez",
    )
    missing = [k for k in REQUIRED_TOP_LEVEL_FIELDS if k not in report]
    assert not missing, f"Faltan campos: {missing}"
    assert report["generado_sin_ia"] is True


def test_valoraciones_and_scores_are_within_schema_bounds():
    report = generate_deterministic_report(
        pdf_bytes=_build_sample_pdf(),
        games_data=_sample_games_data(),
        prefs_data=_sample_prefs_data(),
        employability_score=72,
        candidate_name="Juan Perez",
    )
    valoraciones = report["analisis_cv"]["valoraciones"]
    for k, v in valoraciones.items():
        assert 1 <= v <= 5, f"valoracion {k} fuera de rango 1-5: {v}"
    assert 0 <= report["analisis_cv"]["ats_compatibilidad"] <= 100
    assert 0 <= report["puntuacion_global"] <= 100
    for comp in report["perfil_competencias"][0]["competencias"]:
        assert 0 <= comp["puntuacion"] <= 100


def test_section_extraction_does_not_bleed_into_next_section():
    report = generate_deterministic_report(
        pdf_bytes=_build_sample_pdf(),
        games_data=_sample_games_data(),
        prefs_data=_sample_prefs_data(),
        employability_score=72,
        candidate_name="Juan Perez",
    )
    experiencia = " ".join(report["analisis_cv"]["experiencia"])
    assert "EDUCACION" not in experiencia
    assert "LogiSA" in experiencia


def test_language_level_is_not_borrowed_from_a_different_language():
    report = generate_deterministic_report(
        pdf_bytes=_build_sample_pdf(),
        games_data=_sample_games_data(),
        prefs_data=_sample_prefs_data(),
        employability_score=72,
        candidate_name="Juan Perez",
    )
    idiomas = {i.split(" (")[0]: i for i in report["analisis_cv"]["idiomas"]}
    assert "(B2)" in idiomas.get("Inglés", "")
    assert "(B2)" not in idiomas.get("Francés", "")


def test_never_crashes_on_empty_or_corrupt_pdf():
    for pdf_bytes in (b"", b"not a real pdf", b"%PDF-1.4 corrupt"):
        report = generate_deterministic_report(
            pdf_bytes=pdf_bytes,
            games_data={},
            prefs_data={},
            employability_score=200,  # fuera de rango a propósito
            candidate_name="",
        )
        missing = [k for k in REQUIRED_TOP_LEVEL_FIELDS if k not in report]
        assert not missing, f"Faltan campos con PDF inválido: {missing}"
        assert 0 <= report["puntuacion_global"] <= 100


def test_flags_incoherent_remote_preference_for_on_site_only_profession():
    """Regresion: un usuario real (Ester, Teamworkz) reporto que el motor
    "ni siquiera se daba cuenta" de que pedir trabajo remoto para
    'maquilladora' es imposible -- el informe debe señalar la incoherencia
    en vez de repetirla sin más, y nunca dejar fugar campos internos como
    'coherencia_notas' en la estructura final."""
    report = generate_deterministic_report(
        pdf_bytes=b"",
        games_data={"softSkills": [{"skill": "Atencion al detalle", "score": 75, "level": "Alto"}]},
        prefs_data={"areas": ["Maquilladora"], "workMode": "remoto"},
        employability_score=65,
        candidate_name="Laura",
    )
    assert "coherencia_notas" not in report
    assert "presencial" in report["entornos_ideales"][0].lower()
    assert any(r["modalidad"] == "Presencial" for r in report["roles_recomendados"])
    assert any(r["modalidad"] == "Remoto" for r in report["roles_recomendados"])
    assert "remoto" in report["recomendaciones_personalizadas"][0].lower()


def test_does_not_flag_coherent_remote_preference():
    report = generate_deterministic_report(
        pdf_bytes=b"",
        games_data={"softSkills": [{"skill": "Organizacion", "score": 70, "level": "Alto"}]},
        prefs_data={"areas": ["Atencion al cliente"], "workMode": "remoto"},
        employability_score=65,
        candidate_name="Laura",
    )
    assert "Aviso:" not in report["entornos_ideales"][0]
    assert all(r["modalidad"] != "Presencial" for r in report["roles_recomendados"])


def test_competencias_get_rich_specific_content_and_categories():
    """Las 10 competencias fijas de los minijuegos (games.ts) deben usar el
    banco de contenido especifico (COMPETENCY_CONTENT), no la plantilla
    generica, y agruparse por categoria psicometrica."""
    report = generate_deterministic_report(
        pdf_bytes=b"",
        games_data={"softSkills": [
            {"skill": "Empatía", "score": 90, "level": "Alto"},
            {"skill": "Autoconciencia", "score": 32, "level": "Bajo"},
        ]},
        prefs_data={"areas": ["Atencion al cliente"], "workMode": "presencial"},
        employability_score=70,
        candidate_name="Test",
    )
    categorias = {cat["categoria"] for cat in report["perfil_competencias"]}
    assert "Competencias interpersonales y sociales" in categorias
    assert "Competencias intrapersonales y adaptativas" in categorias
    empatia = next(
        c for cat in report["perfil_competencias"] for c in cat["competencias"] if c["nombre"] == "Empatía"
    )
    assert "comprensión y apoyo" in empatia["explicacion"].lower()
    # No debe usar la plantilla generica de respaldo para una habilidad conocida
    assert "obtiene un resultado" not in empatia["explicacion"].lower()


def test_area_mejora_text_has_no_double_period():
    report = generate_deterministic_report(
        pdf_bytes=b"",
        games_data={"softSkills": [{"skill": "Autoconciencia", "score": 20, "level": "Bajo"}]},
        prefs_data={"areas": ["Atencion al cliente"], "workMode": "presencial"},
        employability_score=60,
        candidate_name="Test",
    )
    assert ".." not in report["areas_mejora"][0]["porque_afecta"]


def test_cv_typos_are_cited_specifically():
    buf = BytesIO()
    c = canvas.Canvas(buf)
    c.drawString(50, 800, "HABILIDADES: Photoshop, Ilustrator, InDesing")
    c.save()
    report = generate_deterministic_report(
        pdf_bytes=buf.getvalue(),
        games_data={"softSkills": [{"skill": "Creatividad", "score": 60, "level": "Medio"}]},
        prefs_data={"areas": ["Diseño"], "workMode": "presencial"},
        employability_score=60,
        candidate_name="Test",
    )
    aspectos = " ".join(report["analisis_cv"]["aspectos_mejorar"])
    assert "InDesign" in aspectos
    assert "Illustrator" in aspectos


def test_pivot_roles_and_tools_are_specific_to_the_sector():
    """El pivote de un oficio presencial concreto debe dar roles y
    herramientas especificas del sector (no un unico rol generico de
    'formacion/venta online')."""
    report = generate_deterministic_report(
        pdf_bytes=b"",
        games_data={"softSkills": [{"skill": "Empatía", "score": 80, "level": "Alto"}]},
        prefs_data={"areas": ["Maquilladora"], "workMode": "remoto"},
        employability_score=70,
        candidate_name="Test",
    )
    titulos = [r["titulo"] for r in report["roles_recomendados"]]
    assert any("belleza" in t.lower() or "cosmética" in t.lower() or "estética" in t.lower() for t in titulos)
    herramientas = [h["nombre"] for h in report["herramientas_recomendadas"]]
    assert any("Perfect Corp" in h or "YouCam" in h for h in herramientas)


def test_cv_resumen_does_not_duplicate_puntos_fuertes_sentences():
    """El resumen del analisis de CV debe ser una sintesis de alto nivel,
    no repetir literalmente las mismas frases que 'puntos_fuertes'/
    'aspectos_mejorar' (bug real: sonaba a copia-pega)."""
    report = generate_deterministic_report(
        pdf_bytes=_build_sample_pdf(),
        games_data=_sample_games_data(),
        prefs_data=_sample_prefs_data(),
        employability_score=72,
        candidate_name="Juan Perez",
    )
    resumen = report["analisis_cv"]["resumen"]
    for frase in report["analisis_cv"]["puntos_fuertes"] + report["analisis_cv"]["aspectos_mejorar"]:
        assert frase not in resumen, f"Frase duplicada entre resumen y bullets: {frase[:60]}"


def test_nivel_badge_matches_explanation_text_tier():
    """Bug real reportado por un usuario: el badge de nivel (Alto/Medio/Bajo)
    y el texto explicativo usaban umbrales DISTINTOS, pudiendo mostrar
    'Bajo' junto a un texto que describe un comportamiento adecuado/medio.
    Ambos deben salir siempre de la misma clasificación."""
    # Puntuacion elegida a proposito para caer en umbrales distintos segun
    # el bug antiguo (nivel mostrado con 80/55, contenido con 70/40): 72
    # daba nivel mostrado "Medio" pero contenido de nivel "alto".
    report = generate_deterministic_report(
        pdf_bytes=b"",
        games_data={"softSkills": [{"skill": "Resiliencia y Flexibilidad", "score": 72, "level": "Bajo"}]},
        prefs_data={"areas": ["Atencion al cliente"], "workMode": "presencial"},
        employability_score=60,
        candidate_name="Test",
    )
    comp = report["perfil_competencias"][0]["competencias"][0]
    # Con las bandas de evidencia (sólida 80+, funcional 50-79, inicial
    # <50), 72 es evidencia funcional en la etiqueta, en el resultado de
    # la actividad y en el texto.
    assert comp["nivel"] == "Evidencia funcional"
    resultado = report["resultados_juegos"][0]
    assert resultado["resultado"].startswith("Evidencia funcional")
    assert "evidencia funcional" in resultado["interpretacion"].lower()
    assert comp["explicacion"].startswith("Evidencia funcional")


def test_resultados_juegos_does_not_repeat_perfil_competencias_paragraph():
    """Bug real: 'Mapeo Psicometrico' repetia literalmente el mismo parrafo
    que 'Perfil de Competencias' para cada habilidad."""
    report = generate_deterministic_report(
        pdf_bytes=b"",
        games_data={"softSkills": [{"skill": "Empatía", "score": 90, "level": "Alto"}]},
        prefs_data={"areas": ["Atencion al cliente"], "workMode": "presencial"},
        employability_score=70,
        candidate_name="Test",
    )
    explicacion = report["perfil_competencias"][0]["competencias"][0]["explicacion"]
    interpretacion = report["resultados_juegos"][0]["interpretacion"]
    assert explicacion not in interpretacion
    assert interpretacion.count("DIMENSIÓN") <= 1


def test_recursos_adicionales_cite_real_named_platforms():
    """El usuario pidio que los recursos formativos digan CUALES (nombre,
    plataforma/enlace), no un generico 'formacion online relacionada'."""
    report = generate_deterministic_report(
        pdf_bytes=b"",
        games_data={"softSkills": [{"skill": "Empatía", "score": 70, "level": "Alto"}]},
        prefs_data={"areas": ["Atencion al cliente"], "workMode": "presencial"},
        employability_score=70,
        candidate_name="Test",
    )
    todo = " ".join(r["nombre"] + " " + r["descripcion"] for r in report["recursos_adicionales"])
    assert any(p in todo for p in ("coursera.org", "activate.withgoogle.com", "edx.org"))
    assert "fundaciononce.es" in todo or "sepe.es" in todo


def test_entrevista_uses_star_structure_and_real_cv_anchor_when_available():
    buf = BytesIO()
    c = canvas.Canvas(buf)
    c.drawString(50, 800, "EXPERIENCIA")
    c.drawString(50, 780, "Gerente en Asociacion Barco Aberto, 2018-2021")
    c.save()
    report = generate_deterministic_report(
        pdf_bytes=buf.getvalue(),
        games_data={"softSkills": [
            {"skill": "Liderazgo", "score": 90, "level": "Alto"},
            {"skill": "Creatividad", "score": 50, "level": "Medio"},
        ]},
        prefs_data={"areas": ["Atencion al cliente"], "workMode": "presencial"},
        employability_score=70,
        candidate_name="Test",
    )
    top = next(r for r in report["resultados_juegos"] if r["juego"] == "Liderazgo")
    assert "STAR" in top["aplicacion_entrevista"]
    assert "Barco Aberto" in top["aplicacion_entrevista"] or "gerente" in top["aplicacion_entrevista"].lower()
    # Todo el informe habla de tú, también el dato tomado del CV.
    assert "tu etapa" in top["aplicacion_entrevista"]


def test_does_not_overclaim_strength_when_all_skills_are_mediocre():
    """Si NINGUNA competencia llega a tier 'alto' (todas 'medio'), el
    informe no debe llamar 'resultado destacado' ni 'activo solido' a la
    mejor del lote, ni 'apalancar' un argumento de candidatura sobre ella."""
    report = generate_deterministic_report(
        pdf_bytes=b"",
        games_data={"softSkills": [
            {"skill": "Empatía", "score": 65, "level": "Medio"},
            {"skill": "Liderazgo", "score": 50, "level": "Medio"},
            {"skill": "Creatividad", "score": 58, "level": "Medio"},
        ]},
        prefs_data={"areas": ["Atencion al cliente"], "workMode": "presencial"},
        employability_score=60,
        candidate_name="Test",
    )
    assert "Ninguna competencia alcanza todavía evidencia sólida" in report["interpretacion_global"]
    assert "activo más sólido" not in report["interpretacion_global"]
    assert "resultado destacado" not in report["fortalezas_principales"][0]["explicacion_practica"]
    assert "apalancando tu resultado" not in report["mensaje_final"]


def test_does_not_overclaim_urgency_when_all_skills_are_strong():
    """Si TODAS las competencias son tier 'alto', la mas baja del lote
    (que sigue siendo alta en terminos absolutos) no debe describirse como
    'brecha urgente' ni 'motivo real de descarte', ni recibir un 'PLAN DE
    CAPACITACION INMEDIATA' alarmista."""
    report = generate_deterministic_report(
        pdf_bytes=b"",
        games_data={"softSkills": [
            {"skill": "Empatía", "score": 95, "level": "Alto"},
            {"skill": "Liderazgo", "score": 80, "level": "Alto"},
            {"skill": "Creatividad", "score": 88, "level": "Alto"},
        ]},
        prefs_data={"areas": ["Atencion al cliente"], "workMode": "presencial"},
        employability_score=90,
        candidate_name="Test",
    )
    assert "brecha más urgente" not in report["interpretacion_global"]
    assert "motivo real de descarte" not in report["interpretacion_global"]
    assert report["areas_mejora"][0]["como_mejorar"] != "PLAN DE CAPACITACIÓN INMEDIATA:"


def test_demanda_laboral_is_independent_of_candidate_score():
    """La demanda laboral es un hecho del mercado, no de la puntuacion del
    candidato -- no debe variar solo porque puntuacion_global es alta."""
    prefs = {"areas": ["Atencion al cliente"], "workMode": "presencial"}
    games = {"softSkills": [{"skill": "Empatía", "score": 70, "level": "Alto"}]}
    r_bajo = generate_deterministic_report(b"", games, prefs, 30, "Test")
    r_alto = generate_deterministic_report(b"", games, prefs, 95, "Test")
    assert r_bajo["roles_recomendados"][0]["demanda_laboral"] == r_alto["roles_recomendados"][0]["demanda_laboral"]


def test_sin_indice_global_y_nivel_roles_consistente():
    """Sin índice global visible: el informe resume por bandas y no
    cita «NN/100» en ningún texto. El nivel Junior/Mid de cada rol
    sigue siendo consistente entre roles."""
    import json

    prefs = {"areas": ["Peluqueria"], "workMode": "remoto"}
    games = {"softSkills": [{"skill": "Empatía", "score": 65, "level": "Medio"}]}
    report = generate_deterministic_report(b"", games, prefs, 65, "Test")
    niveles = {r["nivel"] for r in report["roles_recomendados"]}
    assert len(niveles) == 1, f"niveles inconsistentes entre roles: {niveles}"
    texto = json.dumps(report, ensure_ascii=False)
    assert "/100" not in texto
    assert "puntuación global" not in texto.lower()
    assert "evidencia funcional" in report["interpretacion_global"]
    assert "no se promedian" in report["interpretacion_global"]


def test_plan_accion_has_three_items_per_horizon():
    report = generate_deterministic_report(
        pdf_bytes=_build_sample_pdf(),
        games_data=_sample_games_data(),
        prefs_data=_sample_prefs_data(),
        employability_score=72,
        candidate_name="Juan Perez",
    )
    plan = report["plan_accion"]
    assert len(plan["dias_30"]) == 3
    assert len(plan["dias_60"]) == 3
    assert len(plan["dias_90"]) == 3


def test_diez_competencias_solo_banda_sin_100():
    """Las 10 competencias: solo banda de evidencia en todo el informe,
    sin «NN/100» en ninguna sección ni textos antiguos con sesgo.
    También limpia un informe redactado por IA o ya guardado."""
    import json

    from backend.deterministic_report import apply_evidence_bands

    nombres = [
        "Toma de decisiones", "Pensamiento analítico", "Creatividad",
        "Influencia social", "Curiosidad y aprendizaje",
        "Resiliencia y flexibilidad", "Autoconciencia", "Empatía",
        "Pensamiento Crítico", "Liderazgo",
    ]
    scores = [90, 60, 30, 80, 50, 40, 100, 70, 20, 85]
    games = {"softSkills": [
        {"skill": n, "score": s} for n, s in zip(nombres, scores)
    ], "completedGames": []}
    report = generate_deterministic_report(
        pdf_bytes=_build_sample_pdf(), games_data=games, prefs_data={},
        employability_score=64, candidate_name="Prueba",
    )
    # Igual que en producción: el informe siempre pasa por las bandas
    # de evidencia antes de guardarse o mostrarse.
    report = apply_evidence_bands(report)
    texto = json.dumps(report, ensure_ascii=False)
    assert "/100" not in texto
    for frase in ("señales no verbales", "necesidades implícitas",
                  "parálisis por análisis", "resistencia pasiva",
                  "puntos ciegos", "brecha más urgente",
                  "puntuación global", "PLAN DE CAPACITACIÓN"):
        assert frase not in texto, frase
    comps = [c for g in report["perfil_competencias"] for c in g["competencias"]]
    assert len(comps) == 10
    for comp in comps:
        assert comp["nivel"].startswith("Evidencia"), comp
    bandas = {c["nombre"]: c["nivel"] for c in comps}
    assert bandas["Toma de decisiones"] == "Evidencia sólida"
    assert bandas["Pensamiento analítico"] == "Evidencia funcional"
    assert bandas["Creatividad"] == "Evidencia inicial"
    for juego in report["resultados_juegos"]:
        assert juego["resultado"].startswith("Evidencia"), juego
    for f in report["fortalezas_principales"]:
        assert "SOBRESALIENTE" not in f["nombre"]
    assert report["analisis_cv"]["ats_banda"].startswith("Compatibilidad")
    assert "evidencia sólida en 4 competencias" in report["interpretacion_global"]

    # Informe de IA / ya guardado con el formato antiguo: se limpia igual.
    ia = {
        "puntuacion_global": 70,
        "interpretacion_global": "La puntuación global de 70/100 sitúa el perfil en un nivel de empleabilidad alto.",
        "resumen_ejecutivo": "Destaca liderazgo (85/100). Es la brecha más urgente.",
        "perfil_competencias": [{"categoria": "X", "competencias": [
            {"nombre": "Empatía", "puntuacion": 70, "nivel": "Alto",
             "explicacion": "capta señales no verbales"},
            {"nombre": "Liderazgo", "puntuacion": 85, "nivel": "Alto",
             "explicacion": "lidera (85/100) con resistencia pasiva"},
        ]}],
        "fortalezas_principales": [{"nombre": "LIDERAZGO SOBRESALIENTE",
            "explicacion_practica": "resultado destacado (85/100) en liderazgo"}],
        "areas_mejora": [{"nombre": "EMPATÍA",
            "porque_afecta": "puntos ciegos (70/100)",
            "como_mejorar": "PLAN DE CAPACITACIÓN INMEDIATA:",
            "acciones_concretas": ["Practicar señales no verbales"]}],
        "resultados_juegos": [{"juego": "leadership", "que_mide": "DIMENSIÓN: motivar",
            "resultado": "85/100 (Alto)",
            "interpretacion": "un resultado de 85/100 de nivel alto en esta dimensión",
            "aplicacion_entrevista": "habla de señales no verbales"}],
        "analisis_cv": {"ats_compatibilidad": 80,
                        "ats_explicacion": "Compatibilidad del 80% con ATS."},
        "mensaje_final": "Con una puntuación global de 70/100, sigue subiendo esa puntuación.",
    }
    limpio = apply_evidence_bands(ia)
    texto = json.dumps(limpio, ensure_ascii=False)
    assert "/100" not in texto
    for frase in ("señales no verbales", "resistencia pasiva", "puntos ciegos",
                  "brecha más urgente", "puntuación global", "SOBRESALIENTE",
                  "PLAN DE CAPACITACIÓN", "80%"):
        assert frase not in texto, frase
    comps = limpio["perfil_competencias"][0]["competencias"]
    assert comps[0]["nivel"] == "Evidencia funcional"
    assert comps[1]["nivel"] == "Evidencia sólida"
    assert limpio["resultados_juegos"][0]["resultado"] == "Evidencia sólida"
    assert limpio["resultados_juegos"][0]["juego"] == "Liderazgo"
    assert limpio["analisis_cv"]["ats_banda"] == "Compatibilidad alta"
    assert "evidencia" in limpio["interpretacion_global"]


def _cv_pdf(lines):
    buf = BytesIO()
    c = canvas.Canvas(buf)
    for i, line in enumerate(lines):
        c.drawString(50, 800 - 18 * i, line)
    c.save()
    return buf.getvalue()


def _report_for(job, lines):
    pdf = _cv_pdf(lines) if lines else None
    return generate_deterministic_report(pdf, _sample_games_data(), {"areas": [job]}, 60, "Ana")


def test_trabajo_deseado_que_no_esta_en_el_cv_se_dice_y_se_recomienda_formacion():
    report = _report_for("Maquilladora", ["PERFIL", "Quiero trabajar de maquilladora", "EXPERIENCIA",
                                          "Dependienta en Tienda Sol, 2019 - 2022", "EDUCACION", "Bachillerato, 2018"])
    assert "Maquilladora" in report["analisis_cv"]["aspectos_mejorar"][0]
    assert report["recursos_adicionales"][0]["nombre"] == "Formación para trabajar de Maquilladora"
    assert "formación" in report["plan_accion"]["dias_60"][0]
    assert "no hemos encontrado" in report["recomendaciones_personalizadas"][0]


def test_formacion_relacionada_en_el_cv_no_genera_aviso():
    report = _report_for("Maquilladora", ["EDUCACION", "Curso de maquillaje profesional, 2023"])
    assert all("Maquilladora" not in a for a in report["analisis_cv"]["aspectos_mejorar"])
    assert report["recursos_adicionales"][0]["nombre"] != "Formación para trabajar de Maquilladora"


def test_experiencia_sin_formacion_recomienda_formarse():
    report = _report_for("Cocinero", ["EXPERIENCIA", "Ayudante de cocina en Bar Sol, 2019 - 2022"])
    assert "no formación" in report["recomendaciones_personalizadas"][0]
    assert report["recursos_adicionales"][0]["nombre"] == "Formación para trabajar de Cocinero"


def test_sin_cv_la_formacion_se_propone_sin_afirmar_nada():
    report = _report_for("Jardinero", None)
    assert report["plan_accion"]["dias_60"][0].startswith("Si todavía no tienes formación")
    assert report["recursos_adicionales"][0]["nombre"] == "Formación para trabajar de Jardinero"
