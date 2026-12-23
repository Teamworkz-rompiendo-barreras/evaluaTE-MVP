"""Pruebas de la revisión completa de la API: seguridad de cuentas,
forma de los errores, CV opcional, lectura del CV, coherencia del
informe, PDF y correo."""
import json
from datetime import timedelta
from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfReader
from reportlab.pdfgen import canvas
from sqlalchemy import create_engine, event, inspect, text
from sqlalchemy.pool import StaticPool

from conftest import finish_registration
from backend import accounts as acc
from backend import auth_login
from backend.cv_structure_analyzer import analyze_cv, section_key
from backend.deterministic_report import (
    _requires_on_site_presence,
    apply_evidence_bands,
    generate_deterministic_report,
)
from backend.game_scoring import load_scoring_key, score_answers
from backend.main import app
from backend.pdf_service import build_report_pdf

client = TestClient(app)
EMAIL = "ana@correo.com"


@pytest.fixture(autouse=True)
def fresh_db(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    acc.reset_engine_for_tests(engine)
    sent = []
    monkeypatch.setattr(auth_login, "send_login_code_email", lambda to, code: sent.append((to, code)))
    monkeypatch.setattr(auth_login, "smtp_configured", lambda: True)
    return sent


def register(email=EMAIL, first="Ana", last="Prueba", token=None):
    resp = client.post(
        "/api/register/contact",
        json={"firstName": first, "lastName": last, "email": email, "dataConsent": True},
        headers=bearer(token) if token else {},
    )
    resp = finish_registration(client, resp, email)
    assert resp.status_code == 200, resp.text
    return resp.json()


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def make_cv(lines):
    buf = BytesIO()
    page = canvas.Canvas(buf)
    y = 800
    for line in lines:
        page.drawString(50, y, line)
        y -= 16
    page.save()
    return buf.getvalue()


def pdf_text(pdf_bytes):
    return "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(pdf_bytes)).pages)


def analyze(token, cv=None, prefs=None, games=None):
    return client.post(
        "/api/analyze",
        headers=bearer(token),
        files={"cv_file": ("cv.pdf", cv, "application/pdf")} if cv is not None else None,
        data={
            "game_results": json.dumps(games or {}),
            "preferences": json.dumps(prefs or {"email": EMAIL, "fullName": "Ana Prueba"}),
        },
    )


# ---------------------------------------------------------------------------
# Cuentas y sesiones
# ---------------------------------------------------------------------------

def test_registrar_a_otra_persona_con_mi_sesion_no_toca_mi_cuenta():
    ana = register()
    luis = register("luis@correo.com", "Luis", "Otro", token=ana["access_token"])
    assert luis["status"] == "registrado"
    assert luis["user_id"] != ana["user_id"]
    engine = acc.get_engine()
    mine = acc.find_account_by_id(engine, ana["user_id"])
    assert (mine["email"], mine["first_name"], mine["last_name"]) == (EMAIL, "Ana", "Prueba")
    # Mi sesión sigue siendo de mi cuenta.
    me = client.get("/api/auth/me", headers=bearer(ana["access_token"])).json()["account"]
    assert me["email"] == EMAIL and me["firstName"] == "Ana"


def test_mi_sesion_no_abre_la_cuenta_de_un_correo_ajeno_ya_registrado():
    register("marta@correo.com", "Marta", "Dueña")
    ana = register()
    resp = client.post("/api/register/contact", headers=bearer(ana["access_token"]), json={
        "firstName": "Ana", "lastName": "Prueba", "email": "marta@correo.com", "dataConsent": True,
    }).json()
    assert resp["status"] == "codigo_enviado" and "access_token" not in resp
    marta = acc.find_account_by_email(acc.get_engine(), "marta@correo.com")
    assert marta["first_name"] == "Marta", "el registro no cambia el nombre de una cuenta ajena"


def test_reenviar_mi_registro_actualiza_mi_nombre():
    ana = register()
    again = register(EMAIL, "Ana María", "Prueba", token=ana["access_token"])
    assert again["status"] == "registrado" and again["user_id"] == ana["user_id"]
    assert again["account"]["firstName"] == "Ana María"
    assert "recovery_code" not in again


def test_sin_token_o_con_token_ajeno_la_respuesta_es_401_en_castellano():
    for headers in ({}, bearer("no-es-un-token"), {"Authorization": "Basic abc"}):
        for method, path in (("get", "/api/auth/me"), ("get", "/api/progress"),
                             ("delete", "/api/account/data"), ("post", "/api/auth/recovery-code")):
            resp = getattr(client, method)(path, headers=headers)
            assert resp.status_code == 401, (path, headers)
            assert "sesión" in resp.json()["detail"].lower()


def test_un_token_que_no_es_de_cuenta_no_vale():
    from backend.auth import create_access_token

    token = create_access_token({"sub": "usr_invitado", "type": "guest"})
    assert client.get("/api/auth/me", headers=bearer(token)).status_code == 401


def test_sin_base_de_datos_las_rutas_con_sesion_dan_503(monkeypatch):
    ana = register()
    monkeypatch.setattr(acc, "get_engine", lambda: None)
    resp = client.get("/api/auth/me", headers=bearer(ana["access_token"]))
    assert resp.status_code == 503
    assert isinstance(resp.json()["detail"], str)


# ---------------------------------------------------------------------------
# Códigos de acceso
# ---------------------------------------------------------------------------

def test_pedir_codigo_responde_igual_con_cuenta_y_sin_ella(fresh_db, monkeypatch):
    monkeypatch.setattr(acc, "is_development", lambda: False)
    acc.create_or_link_account(acc.get_engine(), "Ana", "Prueba", EMAIL, data_consent=True)
    known = client.post("/api/auth/request-code", json={"email": EMAIL})
    unknown = client.post("/api/auth/request-code", json={"email": "nadie@correo.com"})
    assert known.status_code == unknown.status_code == 200
    assert known.json() == unknown.json()
    assert [to for to, _ in fresh_db] == [EMAIL], "solo se envía correo a quien tiene cuenta"
    # La espera de reenvío también es la misma: no delata si hay cuenta.
    again_known = client.post("/api/auth/request-code", json={"email": EMAIL})
    again_unknown = client.post("/api/auth/request-code", json={"email": "nadie@correo.com"})
    assert again_known.status_code == again_unknown.status_code == 429
    assert again_known.json().keys() == again_unknown.json().keys()


def test_el_correo_sin_cuenta_no_se_guarda_en_claro_ni_da_un_codigo_valido():
    client.post("/api/auth/request-code", json={"email": "nadie@correo.com"})
    with acc.get_engine().connect() as conn:
        rows = [dict(r._mapping) for r in conn.execute(text("SELECT * FROM login_codes")).fetchall()]
    assert len(rows) == 1
    assert "nadie@correo.com" not in json.dumps(rows)
    assert rows[0]["account_id"] is None and rows[0]["contact_key"].startswith("anon:")
    for code in ("000000", "123456"):
        resp = client.post("/api/auth/verify-code", json={"email": "nadie@correo.com", "code": code})
        assert resp.status_code == 401


def test_si_falla_el_envio_del_correo_la_respuesta_no_cambia(monkeypatch):
    monkeypatch.setattr(acc, "is_development", lambda: False)
    acc.create_or_link_account(acc.get_engine(), "Ana", "Prueba", EMAIL, data_consent=True)

    def boom(to, code):
        raise OSError("smtp caído")

    monkeypatch.setattr(auth_login, "send_login_code_email", boom)
    resp = client.post("/api/auth/request-code", json={"email": EMAIL})
    assert resp.status_code == 200
    assert resp.json()["message"] == auth_login.GENERIC_SENT


def test_cinco_intentos_fallidos_invalidan_el_codigo(fresh_db):
    register()
    client.post("/api/auth/request-code", json={"email": EMAIL})
    code = fresh_db[-1][1]
    wrong = "000000" if code != "000000" else "111111"
    for _ in range(acc.CODE_MAX_ATTEMPTS):
        assert client.post("/api/auth/verify-code", json={"email": EMAIL, "code": wrong}).status_code == 401
    assert client.post("/api/auth/verify-code", json={"email": EMAIL, "code": code}).status_code == 401
    with acc.get_engine().connect() as conn:
        attempts = conn.execute(text("SELECT attempts FROM login_codes WHERE channel = 'email'")).scalar()
    assert attempts == acc.CODE_MAX_ATTEMPTS, "el contador no pasa del límite"


def test_un_codigo_solo_se_puede_usar_una_vez(fresh_db):
    register()
    client.post("/api/auth/request-code", json={"email": EMAIL})
    code = fresh_db[-1][1]
    engine = acc.get_engine()
    row = acc.check_code(engine, acc.contact_key_for(EMAIL), code)
    assert row is not None
    assert acc.consume_code(engine, row["id"]) is True
    assert acc.consume_code(engine, row["id"]) is False, "una segunda petición simultánea no entra"
    assert client.post("/api/auth/verify-code", json={"email": EMAIL, "code": code}).status_code == 401


def test_al_pedir_un_codigo_se_borran_los_de_mas_de_30_dias(monkeypatch):
    monkeypatch.setattr(acc, "PURGE_ONE_IN", 1)  # la limpieza es ocasional: aquí, siempre
    ana = register()
    engine = acc.get_engine()
    with engine.begin() as conn:
        for code_id, days in (("viejo", 31), ("reciente", 29)):
            created = acc._iso(acc._now() - timedelta(days=days))
            conn.execute(
                text("INSERT INTO login_codes (id, contact_key, account_id, channel, code_hash, expires_at, "
                     "attempts, created_at, ip) VALUES (:id, 'email:otra@correo.com', :acc, 'email', 'x', :c, 0, :c, '10.0.0.1')"),
                {"id": code_id, "acc": ana["user_id"], "c": created},
            )
    assert client.post("/api/auth/request-code", json={"email": EMAIL}).status_code == 200
    with engine.connect() as conn:
        ids = {r[0] for r in conn.execute(text("SELECT id FROM login_codes")).fetchall()}
    assert "viejo" not in ids and "reciente" in ids


def test_whatsapp_retirado_responde_410_con_mensaje_legible():
    for method, path in (("get", "/api/auth/whatsapp-webhook"), ("post", "/api/auth/whatsapp-confirm"),
                         ("post", "/api/auth/whatsapp-cualquier-cosa")):
        resp = getattr(client, method)(path)
        assert resp.status_code == 410
        body = resp.json()
        assert isinstance(body["detail"], str) and "WhatsApp" in body["detail"]
        assert body["errors"]["contact"] == body["detail"]


# ---------------------------------------------------------------------------
# Forma de los errores y cuerpos no válidos
# ---------------------------------------------------------------------------

def test_los_cuerpos_que_no_son_un_objeto_dan_400_en_todas_las_rutas():
    ana = register()
    routes = [
        ("post", "/api/auth/request-code", False), ("post", "/api/auth/verify-code", False),
        ("post", "/api/auth/recovery-login", False), ("post", "/api/informe-ia/feedback", True),
        ("post", "/api/export-pdf", True), ("put", "/api/progress", True),
    ]
    for method, path, needs_session in routes:
        for raw in (b"[1, 2]", b'"texto"', b"null", b"7", b"{roto"):
            headers = {"Content-Type": "application/json"}
            if needs_session:
                headers.update(bearer(ana["access_token"]))
            resp = client.request(method.upper(), path, content=raw, headers=headers)
            assert resp.status_code == 400, (path, raw, resp.text)
            assert isinstance(resp.json()["detail"], str)


def test_detail_es_siempre_una_frase_en_castellano():
    ana = register()
    responses = [
        client.get("/api/no-existe"),
        client.get("/api/auth/request-code"),                                  # método no permitido
        client.post("/api/auth/request-code", json={"email": "mal"}),
        client.post("/api/auth/verify-code", json={"email": EMAIL, "code": "1"}),
        client.post("/api/auth/recovery-login", json={"email": EMAIL, "recovery_code": "EVR-AAAA-AAAA-AAAA"}),
        client.post("/api/export-pdf", json={}, headers=bearer(ana["access_token"])),
        client.put("/api/progress", json={"progress": []}, headers=bearer(ana["access_token"])),
        client.post("/api/analyze", headers=bearer(ana["access_token"]),
                    data={"preferences": json.dumps({"email": "otra@correo.com"})}),
    ]
    for resp in responses:
        assert resp.status_code >= 400
        detail = resp.json()["detail"]
        assert isinstance(detail, str) and detail, resp.text
        assert detail not in ("Not Found", "Method Not Allowed", "Not authenticated")
    # Los errores de formulario llevan además un mensaje por campo.
    assert "email" in responses[2].json()["errors"]
    assert "code" in responses[3].json()["errors"]


def test_la_valoracion_del_informe_se_guarda_recortada():
    ana = register()
    resp = client.post("/api/informe-ia/feedback", headers=bearer(ana["access_token"]),
                       json={"rating": {"raro": 1}, "comment": "x" * 5000, "informe": {"a": 1}})
    assert resp.status_code == 200
    with acc.get_engine().connect() as conn:
        row = dict(conn.execute(text("SELECT * FROM feedback_ia")).fetchone()._mapping)
    assert row["user_id"] == ana["user_id"]
    assert row["rating"] == "No especificado" and len(row["comment"]) == 2000


# ---------------------------------------------------------------------------
# Base de datos
# ---------------------------------------------------------------------------

def test_el_esquema_al_dia_cuesta_una_sola_consulta():
    engine = acc.get_engine()
    statements = []
    event.listen(engine, "before_cursor_execute",
                 lambda conn, cursor, statement, *rest: statements.append(statement))
    acc._ensure_tables(engine)
    assert len(statements) == 1 and "evaluate_schema" in statements[0]


def test_indices_de_los_codigos_y_parametros_ocultos_en_los_errores(monkeypatch, tmp_path):
    indexes = {ix["name"] for ix in inspect(acc.get_engine()).get_indexes("login_codes")}
    assert {"idx_login_codes_contact", "idx_login_codes_ip", "idx_login_codes_account"} <= indexes
    # El motor real oculta los parámetros: un error de SQL no lleva datos personales al registro.
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'real.db'}")
    monkeypatch.delenv("BACKEND_DATABASE_URL", raising=False)
    monkeypatch.setattr(acc, "_engine_ready", False)
    monkeypatch.setattr(acc, "_engine", None)
    engine = acc.get_engine()
    assert engine is not None and engine.hide_parameters is True
    with pytest.raises(Exception) as error:
        with engine.begin() as conn:
            conn.execute(text("INSERT INTO tabla_que_no_existe (email) VALUES (:e)"), {"e": "secreto@correo.com"})
    assert "secreto@correo.com" not in str(error.value)


def test_guardar_el_progreso_por_partes_no_pisa_lo_demas():
    ana = register()
    engine = acc.get_engine()
    acc.save_progress(engine, ana["user_id"], progress={"paso": 1})
    acc.save_progress(engine, ana["user_id"], cv={"cvFile": "cv.pdf"})
    acc.save_progress(engine, ana["user_id"], report={"status": "completado"})
    saved = acc.get_progress(engine, ana["user_id"])
    assert (saved["progress"], saved["cv"], saved["report"]) == (
        {"paso": 1}, {"cvFile": "cv.pdf"}, {"status": "completado"})
    acc.save_progress(engine, ana["user_id"], cv=None)
    saved = acc.get_progress(engine, ana["user_id"])
    assert saved["cv"] is None and saved["progress"] == {"paso": 1}
    with engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM account_progress")).scalar() == 1


def test_el_informe_guarda_consentimiento_y_copia_sin_tablas_creadas_a_mano():
    ana = register()
    resp = analyze(ana["access_token"], prefs={"email": EMAIL, "fullName": "Ana Prueba",
                                               "dataConsent": True, "gdprConsent": True})
    assert resp.status_code == 200, resp.text
    resp = analyze(ana["access_token"])  # una segunda vez no choca con la fila de usuario
    assert resp.status_code == 200
    with acc.get_engine().connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM users")).scalar() == 1
        assert conn.execute(text("SELECT COUNT(*) FROM employability_reports")).scalar() == 2
        consents = [tuple(r) for r in conn.execute(text("SELECT data_consent, gdpr_consent FROM user_consents")).fetchall()]
    # El del registro, el del informe con ambos permisos y el del segundo informe.
    assert sorted(consents) == [(0, 0), (1, 0), (1, 1)]


# ---------------------------------------------------------------------------
# Informe: CV opcional e identidad
# ---------------------------------------------------------------------------

def test_el_informe_sin_cv_sale_completo_y_no_habla_del_cv():
    ana = register()
    game_id, info = next(iter(load_scoring_key().items()))
    best = {scene: max(options, key=options.get) for scene, options in info["scenes"].items()}
    resp = analyze(ana["access_token"], games={"answers": {game_id: best}})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "completado"
    report = body["report"]
    assert report["analisis_cv"] is None
    assert report["metodo_generacion"] == "reglas"
    assert report["perfil_competencias"] and report["plan_accion"]["dias_30"]
    rest = json.dumps({k: v for k, v in report.items() if k != "analisis_cv"}, ensure_ascii=False)
    # Nada da el CV por leído: solo quedan el consejo de preparar uno y
    # la herramienta para diseñarlo.
    assert "tu CV" not in rest and "el CV" not in rest
    assert rest.count("CV") == 2
    assert "Preparar un CV" in rest and "Diseñar un CV" in rest
    # Queda guardado en la cuenta.
    saved = client.get("/api/progress", headers=bearer(ana["access_token"])).json()["report"]
    assert saved["report"]["analisis_cv"] is None


def test_un_pdf_sin_texto_se_dice_y_no_se_valora():
    ana = register()
    empty = BytesIO()
    canvas.Canvas(empty).save()
    resp = analyze(ana["access_token"], cv=empty.getvalue())
    assert resp.status_code == 200, resp.text
    cv = resp.json()["report"]["analisis_cv"]
    assert cv["sin_texto"] is True
    assert "No hemos podido leer" in cv["resumen"]
    assert cv["valoraciones"] == {} and cv["puntos_fuertes"] == []
    assert "ats_compatibilidad" not in cv and "ats_banda" not in cv


def test_el_nombre_con_espacios_de_mas_o_mayusculas_distintas_es_el_mismo():
    ana = register(first="Ana  María", last="de la  Prueba")
    resp = analyze(ana["access_token"], prefs={"email": EMAIL, "fullName": "ana maría  de la prueba"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["report"]["datos_personales"]["Nombre"] == "Ana María de la Prueba"
    other = analyze(ana["access_token"], prefs={"email": EMAIL, "fullName": "Luis Otro"})
    assert other.status_code == 422


def test_el_pdf_se_exporta_con_y_sin_analisis_del_cv():
    ana = register()
    report = analyze(ana["access_token"]).json()["report"]
    resp = client.post("/api/export-pdf", headers=bearer(ana["access_token"]),
                       json={"report": report, "candidate_name": "Ana Prueba"})
    assert resp.status_code == 200, resp.text
    assert resp.headers["content-type"] == "application/pdf"
    assert "Informe_EvaluaTE_Ana_Prueba.pdf" in resp.headers["content-disposition"]
    assert "Análisis del CV" not in pdf_text(resp.content)

    with_cv = analyze(ana["access_token"], cv=make_cv(["EXPERIENCIA", "Auxiliar en Tienda Sol, 2019 - 2022"]))
    resp = client.post("/api/export-pdf", headers=bearer(ana["access_token"]),
                       json={"report": with_cv.json()["report"], "candidate_name": "Ana Prueba"})
    assert resp.status_code == 200
    assert "Análisis del CV" in pdf_text(resp.content)


def test_la_nota_de_una_actividad_cuenta_todas_sus_escenas():
    game_id, info = next(iter(load_scoring_key().items()))
    scenes = list(info["scenes"])
    best_first = {scenes[0]: max(info["scenes"][scenes[0]], key=info["scenes"][scenes[0]].get)}
    result = score_answers({game_id: best_first})
    assert result[0]["score"] == round(100 / len(scenes)), "una sola escena bien no da la nota máxima"


# ---------------------------------------------------------------------------
# Lectura del CV
# ---------------------------------------------------------------------------

CV_COMPLETO = [
    "Ana Prueba", "ana@correo.com  600 123 123", "",
    "PERFIL", "", "Administrativa con cinco años de experiencia en atención al cliente.", "",
    "EXPERIENCIA", "",
    "Administrativa en Gestoría López, 2021 - actualidad",
    "- Atención telefónica y gestión de citas.",
    "Formación a nuevos empleados",
    "Experiencia en ventas y caja",
    "Dependienta en Tienda Sol, 2018 - 2021", "",
    "FORMACIÓN", "", "Grado medio en Gestión Administrativa, 2018", "",
    "IDIOMAS", "", "Inglés B1", "",
    "HABILIDADES", "Excel y Word",
]


def test_las_secciones_no_se_pierden_por_lineas_en_blanco_ni_frases_que_parecen_titulos():
    cv = analyze_cv(make_cv(CV_COMPLETO))
    sections = cv["sections"]
    assert set(sections) >= {"profile", "experience", "education", "languages", "skills"}
    assert len(sections["experience"]) == 5, "las frases «Formación a…» y «Experiencia en…» son contenido"
    assert sections["education"] == ["Grado medio en Gestión Administrativa, 2018"]


def test_que_es_un_titulo_de_seccion_y_que_no():
    for header in ("EXPERIENCIA", "Experiencia laboral", "FORMACIÓN ACADÉMICA", "Idiomas:", "Educación"):
        assert section_key(header), header
    for content in ("Formación a nuevos empleados", "Experiencia en ventas y caja", "Idiomas: inglés B2.",
                    "Experiencia de 5 años en hostelería", "Habilidades para trabajar en equipo y aprender rápido"):
        assert section_key(content) is None, content


def _coherence(lines):
    return analyze_cv(make_cv(["EXPERIENCIA"] + lines))


def test_la_coherencia_de_fechas_acepta_los_dos_ordenes_y_detecta_saltos():
    descending = _coherence(["Puesto C, 2021 - actualidad", "Puesto B, 2018 - 2021", "Puesto A, 2015 - 2018"])
    ascending = _coherence(["Puesto A, 2015 - 2018", "Puesto B, 2018 - 2021", "Puesto C, 2021 - actualidad"])
    mixed = _coherence(["Puesto B, 2018 - 2021", "Puesto C, 2022 - 2023", "Puesto A, 2012 - 2015",
                        "Puesto D, 2019 - 2016"])
    assert descending["stars"]["coherencia"] == ascending["stars"]["coherencia"] == 5
    assert mixed["stars"]["coherencia"] < 5 and mixed["coherence_reason"] == "saltos"


def test_sin_fechas_no_se_habla_de_saltos_sino_de_anadir_fechas():
    report = generate_deterministic_report(
        make_cv(["EXPERIENCIA", "Camarera en Bar Sol", "Dependienta en Tienda Luna"]),
        {"softSkills": []}, {}, 0, "Ana")
    cv = report["analisis_cv"]
    improve = " ".join(cv["aspectos_mejorar"])
    assert "No hemos encontrado fechas" in improve
    assert "saltos" not in improve


def test_un_cv_de_vinetas_cortas_es_claro_y_uno_de_parrafos_largos_no():
    short = analyze_cv(make_cv(["EXPERIENCIA"] + [f"- Atención al cliente en tienda {n}" for n in range(12)]))
    long_line = "gestión de " + ", ".join(f"tarea número {n} del departamento" for n in range(14))
    long = analyze_cv(make_cv(["EXPERIENCIA"] + [long_line[:95], long_line[95:190], long_line[190:285]] * 3))
    assert short["stars"]["claridad"] == 5
    assert long["stars"]["claridad"] < short["stars"]["claridad"]


def test_la_ortografia_no_presume_de_perfecta_ni_inventa_erratas():
    clean = analyze_cv(make_cv(["EXPERIENCIA", "Técnica de laboratorio en Kutxabank Zarautz, 2020 - 2023"]))
    assert clean["stars"]["ortografia"] == 4 and clean["typos"] == []
    typo = analyze_cv(make_cv(["HABILIDADES", "Exel y fotoshop"]))
    assert typo["stars"]["ortografia"] < 4 and len(typo["typos"]) == 2


def test_los_idiomas_salen_de_su_apartado_y_un_apellido_no_es_un_idioma():
    report = generate_deterministic_report(
        make_cv(["Lucía Gallego Alemán", "EXPERIENCIA", "Camarera en Bar Sol, 2019 - 2022",
                 "IDIOMAS", "Inglés B2", "Francés"]),
        {"softSkills": []}, {}, 0, "Lucía")
    assert report["analisis_cv"]["idiomas"] == ["Inglés (B2)", "Francés"]
    no_section = generate_deterministic_report(
        make_cv(["Lucía Gallego Alemán", "EXPERIENCIA", "Camarera en Bar Sol, inglés B2, 2019 - 2022"]),
        {"softSkills": []}, {}, 0, "Lucía")
    assert no_section["analisis_cv"]["idiomas"] == ["Inglés (B2)"]


def test_un_pdf_roto_o_enorme_no_rompe_el_informe():
    report = generate_deterministic_report(b"%PDF-1.4 esto no es un PDF de verdad", {}, {}, 0, "Ana")
    assert report["analisis_cv"]["sin_texto"] is True
    many_pages = BytesIO()
    doc = canvas.Canvas(many_pages)
    for number in range(40):
        doc.drawString(50, 800, f"Texto de la hoja número {number}")
        doc.showPage()
    doc.save()
    text_read = analyze_cv(many_pages.getvalue())["text"]
    assert "hoja número 14" in text_read and "hoja número 15" not in text_read


# ---------------------------------------------------------------------------
# Coherencia del informe
# ---------------------------------------------------------------------------

def _report(skills, prefs=None, pdf=None):
    return generate_deterministic_report(pdf, {"softSkills": skills}, prefs or {}, 60, "Ana Prueba")


def test_los_oficios_presenciales_se_detectan_con_acentos_y_sin_falsos_positivos():
    for area in ("Construcción", "Logística", "Estética", "Mecánico de coches", "Reposición", "Conducción",
                 "Restauración", "Almacén", "peluquería"):
        assert _requires_on_site_presence(area), area
    for area in ("Comercio electrónico", "Seguridad informática", "Ciberseguridad", "Trabajo independiente",
                 "Departamento de calidad", "Atención al cliente", "Administración", "Mecanografía",
                 "Tienda online"):
        assert not _requires_on_site_presence(area), area


def test_remoto_en_un_oficio_presencial_se_avisa_bien_escrito():
    report = _report([{"skill": "Empatía", "score": 90}], {"areas": ["Construcción"], "workMode": "remoto"})
    assert report["roles_recomendados"][0]["modalidad"] == "Presencial"
    dumped = json.dumps(report, ensure_ascii=False)
    assert "no es viable de forma presencial" not in dumped
    assert " -- " not in dumped and "tus respuestas, tus respuestas" not in dumped


def test_todas_las_competencias_solidas_no_inventan_un_area_debil():
    report = _report([{"skill": name, "score": 90} for name in ("Empatía", "Liderazgo", "Creatividad")])
    assert len(report["fortalezas_principales"]) == 2
    area = report["areas_mejora"][0]
    assert "evidencia inicial" not in area["porque_afecta"].lower()
    assert "Todas las competencias evaluadas muestran evidencia sólida" in area["porque_afecta"]
    assert "evidencia sólida en 3 competencias" in report["mensaje_final"]
    assert "inicial" not in report["mensaje_final"]


def test_todas_las_competencias_iniciales_no_inventan_una_fortaleza():
    report = _report([{"skill": name, "score": 20} for name in ("Empatía", "Liderazgo")])
    strength = report["fortalezas_principales"][0]["explicacion_practica"]
    assert "Ninguna competencia alcanza todavía evidencia sólida" in strength
    assert not strength.startswith("Evidencia sólida")
    assert "evidencia inicial en 2 competencias" in report["mensaje_final"]
    assert "evidencia sólida en" not in report["mensaje_final"]


def test_el_texto_de_cada_bloque_corresponde_a_su_banda_tambien_al_reexportar():
    report = _report([{"skill": "Empatía", "score": 60}, {"skill": "Liderazgo", "score": 55}])
    again = apply_evidence_bands(json.loads(json.dumps(report)))
    for version in (report, again):
        assert "Evidencia sólida" not in version["fortalezas_principales"][0]["explicacion_practica"]
        assert "Evidencia inicial" not in version["areas_mejora"][0]["porque_afecta"]
    assert again["fortalezas_principales"] == report["fortalezas_principales"]
    assert again["areas_mejora"] == report["areas_mejora"]


def test_sin_actividades_el_informe_lo_dice_y_no_habla_de_respuestas():
    report = _report([])
    assert report["perfil_competencias"] == [] and report["fortalezas_principales"] == []
    assert "Todavía no hay actividades completadas" in report["interpretacion_global"]
    assert "Todavía no hay actividades completadas" in report["mensaje_final"]
    assert "tus respuestas en las actividades" not in report["resumen_ejecutivo"]
    assert report["roles_recomendados"] == [] or all(r["nivel"] == "De entrada" for r in report["roles_recomendados"])


def test_puntuaciones_que_no_son_numeros_no_rompen_el_informe():
    skills = [{"skill": "Empatía", "score": "abc"}, {"skill": "Liderazgo", "score": None},
              {"skill": "Creatividad", "score": float("nan")}, {"skill": "Autoconciencia", "score": "85"},
              {"skill": "Curiosidad y aprendizaje", "score": 1e9}, "no es un objeto", {"score": 50}]
    report = generate_deterministic_report(None, {"softSkills": skills}, "preferencias rotas", "x", None)
    scores = {c["nombre"]: c["puntuacion"] for g in report["perfil_competencias"] for c in g["competencias"]}
    assert scores == {"Empatía": 0, "Liderazgo": 0, "Creatividad": 0, "Autoconciencia": 85,
                      "Curiosidad y aprendizaje": 100}
    assert report["datos_personales"]["Nombre"] == "Persona candidata"
    assert build_report_pdf(report, "Ana")[:4] == b"%PDF"
    # Un informe guardado con datos rotos tampoco rompe la exportación.
    broken = {"perfil_competencias": [{"competencias": [{"nombre": "Empatía", "puntuacion": "mucho"}, 7]}, None],
              "analisis_cv": {"valoraciones": {"formato": "cinco", "claridad": None}, "ats_compatibilidad": "x"},
              "areas_mejora": "nada", "roles_recomendados": [None, {"titulo": 3}], "plan_accion": []}
    assert build_report_pdf(broken, "Ana")[:4] == b"%PDF"


def test_el_informe_habla_siempre_de_tu():
    report = _report(
        [{"skill": name, "score": score} for name, score in
         (("Toma de decisiones", 90), ("Empatía", 60), ("Liderazgo", 20), ("Autoconciencia", 55))],
        {"areas": ["Peluquería"], "workMode": "remoto"},
        make_cv(["EXPERIENCIA", "Gerente en Asociación Mar, 2018 - 2021"]),
    )
    dumped = json.dumps(report, ensure_ascii=False)
    for third_person in ("Puede citar", "Puede explicar", "Puede mostrar", "Puede describir", "su responsable",
                         "su empatía", "su experiencia", "el candidato", "la candidata", "el usuario"):
        assert third_person not in dumped, third_person
    for jargon in ("Transferencia a Entrevista", "Justificación de encaje", "DIMENSIÓN:", "CAPACITACIÓN"):
        assert jargon not in dumped, jargon
    assert all(item["aplicacion_entrevista"].startswith("Puedes") for item in report["resultados_juegos"])


# ---------------------------------------------------------------------------
# PDF
# ---------------------------------------------------------------------------

def test_el_pdf_lleva_idioma_titulo_autor_e_indice():
    report = _report([{"skill": "Empatía", "score": 90}], {"areas": ["Administración"]}, make_cv(CV_COMPLETO))
    reader = PdfReader(BytesIO(build_report_pdf(report, "Ana Prueba")))
    assert reader.trailer["/Root"]["/Lang"] == "es-ES"
    assert reader.metadata.title == "Informe de empleabilidad de Ana Prueba"
    assert reader.metadata.author == "Teamworkz"
    titles = [entry.title for entry in reader.outline]
    assert "Análisis del CV" in titles and "Plan de acción" in titles and "Mensaje final" in titles
    content = pdf_text(build_report_pdf(report, "Ana Prueba"))
    assert "EvalúaTE" in content and "EvaluaTE" not in content
    assert "5 de 5" in content, "las valoraciones del CV van en texto"


def test_el_pdf_escribe_nombres_con_caracteres_de_otros_alfabetos():
    report = _report([{"skill": "Empatía", "score": 90}], {"areas": ["Atención al cliente"]})
    name = "Łukasz Żółć Ελένη Иванова"
    report["datos_personales"]["Nombre"] = name
    content = pdf_text(build_report_pdf(report, name))
    for word in ("Łukasz", "Żółć", "Ελένη", "Иванова", "Empatía"):
        assert word in content, word
    # Lo que ninguna fuente tiene se sustituye sin romper el PDF.
    assert build_report_pdf(report, "李雷 😀 \x00\x07 <b>Ana</b> & co")[:4] == b"%PDF"
    # Las fuentes van siempre incrustadas (PDF/UA), pero solo el subconjunto usado.
    assert len(build_report_pdf(_report([{"skill": "Empatía", "score": 90}]), "Íñigo Núñez")) < 150_000


def test_un_texto_mas_alto_que_una_pagina_pasa_de_pagina_sin_romper_el_pdf():
    # Una competencia sin texto propio, para que los textos largos se conserven.
    report = _report([{"skill": "Trabajo en equipo", "score": 20}])
    long_text = " ".join(f"Frase número {n} de un texto muy largo." for n in range(900))
    report["mensaje_final"] = long_text
    report["areas_mejora"][0]["porque_afecta"] = long_text
    report["areas_mejora"][0]["acciones_concretas"] = [long_text[:3000]] * 4
    report["perfil_competencias"][0]["competencias"][0]["explicacion"] = long_text
    pdf = build_report_pdf(report, "Ana")
    reader = PdfReader(BytesIO(pdf))
    assert len(reader.pages) > 8
    assert " ".join(pdf_text(pdf).split()).count("Frase número 899 de un texto muy largo.") == 3


def test_el_pdf_sin_cv_no_tiene_ese_apartado_y_sin_texto_lo_explica():
    without = _report([{"skill": "Empatía", "score": 90}])
    assert without["analisis_cv"] is None
    content = pdf_text(build_report_pdf(without, "Ana"))
    assert "Análisis del CV" not in content and "Perfil de competencias" in content

    unreadable = _report([{"skill": "Empatía", "score": 90}], pdf=b"")
    content = pdf_text(build_report_pdf(unreadable, "Ana"))
    assert "No hemos podido leer el texto de tu CV" in content
    assert "de 5" not in content and "Compatibilidad" not in content


def test_el_marcado_de_terceros_nunca_se_interpreta():
    report = _report([{"skill": "Empatía", "score": 90}], {"areas": ['<font color="red">Ventas</font>'],
                                                           "needs": ["<b>Horario</b> & <br/> flexible"]})
    content = pdf_text(build_report_pdf(report, "Ana <i>Prueba</i>"))
    assert "<b>Horario</b>" in content and '<font color="red">Ventas</font>' in content


# ---------------------------------------------------------------------------
# Correo
# ---------------------------------------------------------------------------

def test_el_correo_lleva_remitente_fecha_identificador_y_solo_el_codigo(monkeypatch):
    monkeypatch.setenv("EMAIL_USER", "usuario-smtp@proveedor.com")
    monkeypatch.delenv("EMAIL_FROM", raising=False)
    message = auth_login.build_login_code_email("ana@correo.com", "123456")
    assert "usuario-smtp@proveedor.com" in message["From"], "sin EMAIL_FROM se usa EMAIL_USER"
    monkeypatch.setenv("EMAIL_FROM", "hola@teamworkz.co")
    message = auth_login.build_login_code_email("ana@correo.com", "123456")
    assert message["From"].endswith("<hola@teamworkz.co>")
    assert message["Date"] and message["Message-ID"].endswith("@teamworkz.co>")
    assert message["Subject"] == "Tu código de acceso a EvalúaTE"
    body = message.get_body(("plain",)).get_content()
    assert "123456" in body and "EvalúaTE" in body
    assert "informe" not in body.lower()
    assert 'lang="es"' in message.get_body(("html",)).get_content()


def test_el_puerto_465_usa_ssl_directo_y_el_587_starttls(monkeypatch):
    calls = []

    class FakeSMTP:
        def __init__(self, server, port, **kwargs):
            calls.append((type(self).__name__, port))

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def starttls(self, **kwargs):
            calls.append(("starttls",))

        def login(self, user, password):
            calls.append(("login", user))

        def send_message(self, message, to_addrs=None):
            assert to_addrs == [message["To"]], "el destinatario va explícito"
            calls.append(("send", message["To"]))

    class FakeSMTPSSL(FakeSMTP):
        pass

    monkeypatch.undo()  # la función real, no el doble de la fixture
    monkeypatch.setattr(auth_login.smtplib, "SMTP", FakeSMTP)
    monkeypatch.setattr(auth_login.smtplib, "SMTP_SSL", FakeSMTPSSL)
    monkeypatch.setenv("SMTP_SERVER", "smtp.proveedor.com")
    monkeypatch.setenv("EMAIL_USER", "usuario")
    monkeypatch.setenv("EMAIL_PASSWORD", "clave")
    monkeypatch.setenv("SMTP_PORT", "465")
    auth_login.send_login_code_email("ana@correo.com", "123456")
    assert calls == [("FakeSMTPSSL", 465), ("login", "usuario"), ("send", "ana@correo.com")]
    calls.clear()
    monkeypatch.setenv("SMTP_PORT", "587")
    auth_login.send_login_code_email("ana@correo.com", "123456")
    assert calls == [("FakeSMTP", 587), ("starttls",), ("login", "usuario"), ("send", "ana@correo.com")]


# ---------------------------------------------------------------------------
# Arranque ligero
# ---------------------------------------------------------------------------

def test_arrancar_la_api_no_carga_las_librerias_pesadas():
    import subprocess
    import sys

    code = (
        "import sys, backend.main; "
        "heavy = [m for m in ('reportlab', 'pypdf', 'backend.pdf_builder', 'backend.deterministic_report') "
        "if m in sys.modules]; print(heavy)"
    )
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert result.stdout.strip() == "[]", result.stdout + result.stderr


def test_el_registro_no_dice_si_el_correo_ya_tiene_cuenta(fresh_db, monkeypatch):
    monkeypatch.setattr(acc, "is_development", lambda: False)
    monkeypatch.setattr(auth_login, "smtp_configured", lambda: True)
    monkeypatch.setattr("backend.main.smtp_configured", lambda: True)
    acc.create_or_link_account(acc.get_engine(), "Marta", "Dueña", "marta@correo.com", data_consent=True)
    body = {"firstName": "Ana", "lastName": "Prueba", "dataConsent": True}
    known = client.post("/api/register/contact", json={**body, "email": "marta@correo.com"})
    new = client.post("/api/register/contact", json={**body, "email": "nueva@correo.com"})
    assert known.status_code == new.status_code == 200
    assert known.json() == new.json() == {"status": "codigo_enviado", "channel": "email"}
    assert [to for to, _ in fresh_db] == ["marta@correo.com", "nueva@correo.com"]
