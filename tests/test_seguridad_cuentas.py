"""Registro de un correo ajeno, borrado completo y subida del CV."""
import json
import os
import sys

os.environ.setdefault("SECRET_KEY", "test-secret-key-for-local-tests-only")
os.environ["APP_ENV"] = "development"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.pool import StaticPool

from conftest import finish_registration
from backend.auth import account_token
from backend import accounts as acc
from backend import auth_login
from backend.main import app

client = TestClient(app)
EMAIL = "victima@correo.com"


@pytest.fixture(autouse=True)
def fresh_db(monkeypatch):
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    acc.reset_engine_for_tests(engine)
    sent = {}
    monkeypatch.setattr(auth_login, "send_login_code_email",
                        lambda to, code: sent.update({"to": to, "code": code}))
    monkeypatch.setattr(auth_login, "smtp_configured", lambda: True)
    return sent


def headers(token):
    return {"Authorization": f"Bearer {token}"}


def register(email=EMAIL, token=None):
    return finish_registration(client, client.post(
        "/api/register/contact",
        headers=headers(token) if token else {},
        json={"firstName": "Ana", "lastName": "Prueba", "email": email, "dataConsent": True},
    ), email)


def login_with_email_code(sent, email=EMAIL):
    assert client.post("/api/auth/request-code", json={"email": email}).status_code == 200
    resp = client.post("/api/auth/verify-code", json={"email": email, "code": sent["code"]})
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_quien_registra_un_correo_ajeno_pierde_el_acceso_cuando_entra_su_duena(fresh_db):
    # Una sesión y un código dados antes de que nadie probara el correo
    # (así los entregaban las versiones anteriores del registro).
    engine = acc.get_engine()
    account, _ = acc.create_or_link_account(engine, "Ana", "Prueba", EMAIL, data_consent=True)
    old_recovery = acc.issue_recovery_code(engine, account["id"])
    intruso = {"access_token": account_token(acc.find_account_by_id(engine, account["id"])),
               "recovery_code": old_recovery}
    assert client.get("/api/auth/me", headers=headers(intruso["access_token"])).status_code == 200

    # La dueña del correo entra con el código que le llega al correo.
    duena = login_with_email_code(fresh_db)
    assert duena["recovery_code"], "la primera verificación entrega un código de recuperación nuevo"
    assert duena["recovery_code"] != intruso["recovery_code"]

    # La sesión anterior deja de valer en todos los endpoints.
    old = headers(intruso["access_token"])
    assert client.get("/api/auth/me", headers=old).status_code == 401
    assert client.get("/api/progress", headers=old).status_code == 401
    assert client.put("/api/progress", headers=old, json={"progress": {}}).status_code == 401
    assert client.post("/api/auth/recovery-code", headers=old).status_code == 401
    assert client.delete("/api/account/data", headers=old).status_code == 401

    # El código de recuperación del registro tampoco.
    with_old_code = client.post("/api/auth/recovery-login", json={
        "email": EMAIL, "recovery_code": intruso["recovery_code"],
    })
    assert with_old_code.status_code == 401

    # Y reenviar el registro con la sesión caducada no da una nueva.
    with acc.get_engine().begin() as conn:
        conn.execute(text("DELETE FROM login_codes"))
    again = client.post("/api/register/contact", headers=headers(intruso["access_token"]), json={
        "firstName": "Ana", "lastName": "Prueba", "email": EMAIL, "dataConsent": True,
    }).json()
    assert again["status"] == "codigo_enviado"
    assert "access_token" not in again

    # La dueña sigue dentro y su código nuevo funciona.
    assert client.get("/api/auth/me", headers=headers(duena["access_token"])).status_code == 200
    recovered = client.post("/api/auth/recovery-login", json={
        "email": EMAIL, "recovery_code": duena["recovery_code"],
    })
    assert recovered.status_code == 200


def test_la_segunda_entrada_por_correo_no_cierra_sesiones_ni_rota_el_codigo(fresh_db):
    register()
    first = login_with_email_code(fresh_db)
    # Saltar la espera de reenvío de 60 s.
    with acc.get_engine().begin() as conn:
        conn.execute(text("UPDATE login_codes SET created_at = '2020-01-01T00:00:00+00:00'"))
    second = login_with_email_code(fresh_db)
    assert "recovery_code" not in second
    assert client.get("/api/auth/me", headers=headers(first["access_token"])).status_code == 200
    assert client.get("/api/auth/me", headers=headers(second["access_token"])).status_code == 200


def test_borrar_los_datos_borra_tambien_nombre_e_informes(fresh_db):
    ana = register().json()
    engine = acc.get_engine()
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO employability_reports (id, user_id, report_json) VALUES ('r1', :u, '{}')"), {"u": ana["user_id"]})
        conn.execute(text("INSERT INTO employability_reports (id, user_id, report_json) VALUES ('r2', 'acc_otra', '{}')"))
        conn.execute(text("INSERT INTO user_consents (id, user_id) VALUES ('c1', :u)"), {"u": ana["user_id"]})
        conn.execute(text("INSERT INTO feedback_ia (id, user_id, rating) VALUES ('f1', :u, 'util')"), {"u": ana["user_id"]})
        conn.execute(text("INSERT INTO users (id, email) VALUES (:u, 'x@guest.evalua.te')"), {"u": ana["user_id"]})

    assert client.delete("/api/account/data", headers=headers(ana["access_token"])).status_code == 200

    with engine.connect() as conn:
        reports = [r[0] for r in conn.execute(text("SELECT id FROM employability_reports")).fetchall()]
        consents = conn.execute(text("SELECT COUNT(*) FROM user_consents")).scalar()
        users = conn.execute(text("SELECT COUNT(*) FROM users")).scalar()
        feedback = conn.execute(text("SELECT COUNT(*) FROM feedback_ia")).scalar()
        row = dict(conn.execute(text("SELECT * FROM accounts WHERE id = :u"), {"u": ana["user_id"]}).fetchone()._mapping)
    assert reports == ["r2"], "solo se borran los informes de esta cuenta"
    assert consents == 0 and users == 0 and feedback == 0
    assert row["first_name"] is None and row["last_name"] is None and row["phone"] is None
    assert row["email"] == EMAIL, "queda el correo para poder volver a entrar"


def test_borrar_funciona_aunque_no_existan_las_tablas_de_informes(fresh_db):
    ana = register().json()
    assert client.delete("/api/account/data", headers=headers(ana["access_token"])).status_code == 200


def _analyze(token, content, filename="cv.pdf"):
    return client.post(
        "/api/analyze",
        headers=headers(token),
        files={"cv_file": (filename, content, "application/pdf")},
        data={
            "game_results": json.dumps({}),
            "preferences": json.dumps({"email": EMAIL, "fullName": "Ana Prueba"}),
        },
    )


def test_la_subida_rechaza_lo_que_no_es_un_pdf(fresh_db):
    ana = register().json()
    resp = _analyze(ana["access_token"], b"MZ\x90\x00 esto no es un PDF")
    assert resp.status_code == 415


def test_la_subida_rechaza_un_pdf_demasiado_grande(fresh_db):
    ana = register().json()
    resp = _analyze(ana["access_token"], b"%PDF-1.4\n" + b"0" * (4 * 1024 * 1024 + 1))
    assert resp.status_code == 413
    assert "4 MB" in resp.json()["detail"]


def test_sin_actividades_el_informe_no_inventa_competencias(fresh_db):
    from backend.deterministic_report import generate_deterministic_report

    report = generate_deterministic_report(
        pdf_bytes=b"%PDF-1.4\n%%EOF", games_data={}, prefs_data={"email": EMAIL},
        employability_score=70, candidate_name="Ana Prueba",
    )
    dumped = json.dumps(report, ensure_ascii=False)
    assert "Adaptabilidad" not in dumped
    assert "Toma de decisiones" not in dumped


def test_ya_no_hay_sesion_de_invitado():
    assert client.post("/api/auth/guest-token").status_code in (404, 405)


def test_el_servidor_recalcula_la_puntuacion_desde_las_respuestas():
    from backend.game_scoring import load_scoring_key, score_answers

    key = load_scoring_key()
    game_id, info = next(iter(key.items()))
    best = {scene: max(options, key=options.get) for scene, options in info["scenes"].items()}
    worst = {scene: min(options, key=options.get) for scene, options in info["scenes"].items()}

    top = score_answers({game_id: best})
    assert top == [{"skill": info["skill"], "score": 100, "level": "alto", "confidence": 100}]
    assert score_answers({game_id: worst})[0]["score"] < 50
    # Opciones inventadas valen 0; actividades desconocidas o vacías no aparecen.
    assert score_answers({game_id: {scene: "no-existe" for scene in best}})[0]["score"] == 0
    assert score_answers({"actividad-falsa": {"x": "y"}, game_id: {}}) == []
    assert score_answers("no es un diccionario") == []


def test_el_informe_usa_la_puntuacion_recalculada_y_no_la_enviada(fresh_db, monkeypatch):
    from backend.game_scoring import load_scoring_key

    from backend import report_engine

    captured = {}

    def fake_build(pdf_bytes, soft_skills, prefs_data, score, name):
        captured["soft_skills"] = soft_skills
        return {}

    monkeypatch.setattr(report_engine, "build_report", fake_build)
    ana = register().json()
    game_id, info = next(iter(load_scoring_key().items()))
    worst = {scene: min(options, key=options.get) for scene, options in info["scenes"].items()}
    resp = client.post(
        "/api/analyze",
        headers=headers(ana["access_token"]),
        files={"cv_file": ("cv.pdf", b"%PDF-1.4\n%%EOF", "application/pdf")},
        data={
            "game_results": json.dumps({
                "softSkills": [{"skill": info["skill"], "score": 100, "level": "alto"}],
                "answers": {game_id: worst},
            }),
            "preferences": json.dumps({"email": EMAIL, "fullName": "Ana Prueba"}),
        },
    )
    assert resp.status_code == 200, resp.text
    sent = captured["soft_skills"]
    assert len(sent) == 1 and sent[0]["skill"] == info["skill"]
    assert sent[0]["score"] < 50, "manda la puntuación de las respuestas, no la que dice el navegador"
