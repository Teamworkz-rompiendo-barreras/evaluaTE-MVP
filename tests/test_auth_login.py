"""Login sin contraseña por correo + código de recuperación (sin WhatsApp)."""
import os
import sys
from datetime import datetime, timedelta, timezone

os.environ.setdefault("SECRET_KEY", "test-secret-key-for-local-tests-only")
os.environ["APP_ENV"] = "development"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.pool import StaticPool

from conftest import finish_registration
from backend import accounts as acc
from backend import auth_login
from backend.main import app

client = TestClient(app)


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


def register(email="ana@correo.com", whatsapp=""):
    resp = client.post("/api/register/contact", json={
        "firstName": "Ana", "lastName": "Prueba", "email": email,
        "whatsapp": whatsapp, "dataConsent": True,
    })
    resp = finish_registration(client, resp, email)
    assert resp.status_code == 200, resp.text
    return resp.json()


def seed_legacy_whatsapp_account(phone="+34600000002"):
    """Cuenta antigua solo-WhatsApp, como las creadas antes del
    2026-12-22: se siembra directa porque el registro ya no las crea."""
    import uuid as _uuid
    from backend.auth import create_access_token
    engine = acc.get_engine()
    account_id = f"acc_{_uuid.uuid4().hex}"
    with engine.begin() as conn:
        conn.execute(
            text("INSERT INTO accounts (id, email, phone, first_name, last_name, created_at) "
                 "VALUES (:id, NULL, :phone, 'Ana', 'Prueba', '2026-12-20T00:00:00+00:00')"),
            {"id": account_id, "phone": phone},
        )
    token = create_access_token(data={"sub": account_id, "type": "account"},
                                expires_delta=timedelta(days=7))
    return {"user_id": account_id, "access_token": token}


def request_code(payload):
    return client.post("/api/auth/request-code", json=payload)


def verify(payload):
    return client.post("/api/auth/verify-code", json=payload)


def auth_headers(token):
    return {"Authorization": f"Bearer {token}"}


def test_registro_crea_cuenta_y_token_de_cuenta():
    data = register()
    assert data["account"]["email"] == "ana@correo.com"
    assert data["user_id"].startswith("acc_")
    me = client.get("/api/auth/me", headers=auth_headers(data["access_token"]))
    assert me.status_code == 200
    assert me.json()["account"]["firstName"] == "Ana"


def test_registro_contacto_existente_no_emite_sesion():
    """EV-23: registrar de nuevo un contacto existente no abre su
    cuenta; solo quien ya tiene sesión de esa cuenta continúa."""
    ana = register()
    assert ana["existing"] is False
    # Sin sesión: mismo contacto, sin token y sin datos de la cuenta.
    again = client.post("/api/register/contact", json={
        "firstName": "Otra", "lastName": "Persona", "email": "ana@correo.com",
        "whatsapp": "", "dataConsent": True,
    })
    assert again.status_code == 200, again.text
    body = again.json()
    assert body["status"] == "codigo_enviado"
    assert "access_token" not in body and "account" not in body
    # El intento no ha cambiado el nombre de la cuenta.
    me = client.get("/api/auth/me", headers=auth_headers(ana["access_token"]))
    assert me.json()["account"]["firstName"] == "Ana"
    # Con sesión de la propia cuenta (reenvío del paso 1) sí continúa.
    resend = client.post(
        "/api/register/contact",
        headers=auth_headers(ana["access_token"]),
        json={"firstName": "Ana", "lastName": "Prueba", "email": "ana@correo.com",
              "whatsapp": "", "dataConsent": True},
    )
    assert resend.status_code == 200, resend.text
    assert resend.json()["existing"] is True
    assert resend.json()["user_id"] == ana["user_id"]
    assert resend.json()["access_token"]


def test_reenvio_paso1_con_sesion_propia_actualiza_nombre_y_conserva_progreso():
    """EV-25: reanudar el registro con sesión propia actualiza el
    nombre de la cuenta y no toca el progreso guardado."""
    ana = register()
    client.put("/api/progress", headers=auth_headers(ana["access_token"]),
               json={"progress": {"completedGames": ["g1"],
                                  "personal": {"sessionId": ana["user_id"], "email": "ana@correo.com",
                                               "completed": False}}})
    resend = client.post(
        "/api/register/contact",
        headers=auth_headers(ana["access_token"]),
        json={"firstName": "Ana María", "lastName": "Prueba Dos",
              "email": "ana@correo.com", "whatsapp": "", "dataConsent": True},
    )
    assert resend.status_code == 200, resend.text
    assert resend.json()["existing"] is True
    assert resend.json()["user_id"] == ana["user_id"]
    assert resend.json()["access_token"]
    me = client.get("/api/auth/me", headers=auth_headers(ana["access_token"]))
    assert me.json()["account"]["firstName"] == "Ana María"
    assert me.json()["account"]["lastName"] == "Prueba Dos"
    progress = client.get("/api/progress", headers=auth_headers(ana["access_token"]))
    assert progress.json()["progress"]["completedGames"] == ["g1"]
    assert progress.json()["progress"]["personal"]["completed"] is False


def test_registro_segunda_cuenta_tras_la_primera():
    """EV-23: B tras A es otra cuenta, nueva y sin progreso."""
    ana = register("ana@correo.com")
    client.put("/api/progress", headers=auth_headers(ana["access_token"]),
               json={"progress": {"completedGames": ["g1"],
                                  "personal": {"sessionId": ana["user_id"], "email": "ana@correo.com"}}})
    luis = register("luis@correo.com")
    assert luis["existing"] is False
    assert luis["user_id"] != ana["user_id"]
    other = client.get("/api/progress", headers=auth_headers(luis["access_token"]))
    assert other.json()["progress"] is None


def test_ciclo_completo_codigo_por_correo(fresh_db):
    register()
    resp = request_code({"email": "ana@correo.com"})
    assert resp.status_code == 200
    code = fresh_db["code"]
    assert fresh_db["to"] == "ana@correo.com"
    ok = verify({"email": "ana@correo.com", "code": code})
    assert ok.status_code == 200, ok.text
    assert ok.json()["account"]["email"] == "ana@correo.com"
    # Un solo uso: el mismo código ya no vale.
    again = verify({"email": "ana@correo.com", "code": code})
    assert again.status_code == 401


def test_codigo_no_se_guarda_en_claro():
    register()
    request_code({"email": "ana@correo.com"})
    engine = acc.get_engine()
    with engine.connect() as conn:
        row = conn.execute(text("SELECT code_hash FROM login_codes WHERE channel = 'email'")).fetchone()
    stored = dict(row._mapping)["code_hash"]
    assert len(stored) == 64  # HMAC-SHA256 hex, nunca el código de 6 dígitos
    assert stored != "000000"


def test_codigo_incorrecto_y_limite_de_intentos(fresh_db):
    register()
    request_code({"email": "ana@correo.com"})
    for _ in range(5):
        bad = verify({"email": "ana@correo.com", "code": "999999" if fresh_db["code"] != "999999" else "111111"})
        assert bad.status_code == 401
    # Tras 5 intentos ni el código correcto entra.
    blocked = verify({"email": "ana@correo.com", "code": fresh_db["code"]})
    assert blocked.status_code == 401


def test_codigo_caducado(fresh_db):
    register()
    request_code({"email": "ana@correo.com"})
    engine = acc.get_engine()
    past = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    with engine.begin() as conn:
        conn.execute(text("UPDATE login_codes SET expires_at = :p"), {"p": past})
    resp = verify({"email": "ana@correo.com", "code": fresh_db["code"]})
    assert resp.status_code == 401


def test_anti_enumeracion(fresh_db):
    register()
    known = request_code({"email": "ana@correo.com"})
    unknown = request_code({"email": "nadie@correo.com"})
    assert known.status_code == unknown.status_code == 200
    assert known.json()["message"] == unknown.json()["message"]
    # Para la cuenta inexistente no se envía correo ni se guarda código.
    engine = acc.get_engine()
    with engine.connect() as conn:
        count = conn.execute(
            text("SELECT COUNT(*) AS c FROM login_codes WHERE contact_key = 'email:nadie@correo.com'")
        ).fetchone()
    assert dict(count._mapping)["c"] == 0


def test_reenvio_con_espera():
    register()
    assert request_code({"email": "ana@correo.com"}).status_code == 200
    second = request_code({"email": "ana@correo.com"})
    assert second.status_code == 429


def test_aislamiento_de_progreso_entre_cuentas():
    ana = register("ana@correo.com")
    luis = register("luis@correo.com")
    put = client.put("/api/progress", headers=auth_headers(ana["access_token"]),
                     json={"progress": {"completedGames": ["g1"],
                                        "personal": {"sessionId": ana["user_id"], "email": "ana@correo.com"}},
                           "report": {"score": 70}})
    assert put.status_code == 200
    mine = client.get("/api/progress", headers=auth_headers(ana["access_token"]))
    assert mine.json()["progress"]["completedGames"] == ["g1"]
    other = client.get("/api/progress", headers=auth_headers(luis["access_token"]))
    assert other.json()["progress"] is None
    assert other.json()["report"] is None


def test_borrar_datos_de_la_cuenta():
    ana = register()
    client.put("/api/progress", headers=auth_headers(ana["access_token"]),
               json={"progress": {"personal": {"sessionId": ana["user_id"], "email": "ana@correo.com",
                                               "firstName": "Ana"}}})
    deleted = client.delete("/api/account/data", headers=auth_headers(ana["access_token"]))
    assert deleted.status_code == 200
    # El borrado cierra las sesiones abiertas.
    assert client.get("/api/auth/me", headers=auth_headers(ana["access_token"])).status_code == 401
    # La cuenta sigue existiendo (queda vacía): se entra de nuevo con un código.
    code = request_code({"email": "ana@correo.com"}).json()["dev_code"]
    token = verify({"email": "ana@correo.com", "code": code}).json()["access_token"]
    after = client.get("/api/progress", headers=auth_headers(token))
    assert after.json()["progress"] is None
    me = client.get("/api/auth/me", headers=auth_headers(token))
    assert me.status_code == 200 and me.json()["account"]["firstName"] is None


def test_put_tardio_tras_borrado_no_recrea_snapshot():
    """EV-32: el token que borró los datos ya no puede guardar.

    Un PUT tardío con ese token (debounce o pestaña que aún no
    procesó el cierre) recreaba el snapshot borrado y la cuenta
    renacía en falsa recuperación. Un token nuevo sí guarda.
    """
    ana = register()
    client.put("/api/progress", headers=auth_headers(ana["access_token"]),
               json={"progress": {"personal": {"sessionId": ana["user_id"], "email": "ana@correo.com",
                                               "firstName": "Ana"}}})
    deleted = client.delete("/api/account/data", headers=auth_headers(ana["access_token"]))
    assert deleted.status_code == 200
    late = client.put("/api/progress", headers=auth_headers(ana["access_token"]),
                      json={"progress": {"personal": {"sessionId": ana["user_id"], "email": "ana@correo.com",
                                                      "firstName": "Ana"}}})
    assert late.status_code == 409, late.text
    assert "version" not in late.json(), "no es un conflicto de versiones"
    # Acceso nuevo (código por correo): token distinto, guarda bien.
    code = request_code({"email": "ana@correo.com"}).json()["dev_code"]
    verified = verify({"email": "ana@correo.com", "code": code})
    assert verified.status_code == 200, verified.text
    new_token = verified.json()["access_token"]
    assert new_token != ana["access_token"]
    after = client.get("/api/progress", headers=auth_headers(new_token))
    assert after.json()["progress"] is None, "la fila borrada no se recrea"
    saved = client.put("/api/progress", headers=auth_headers(new_token),
                       json={"progress": {"personal": {"sessionId": ana["user_id"], "email": "ana@correo.com",
                                                       "firstName": "Ana"}}})
    assert saved.status_code == 200, saved.text
    mine = client.get("/api/progress", headers=auth_headers(new_token))
    assert mine.json()["progress"]["personal"]["firstName"] == "Ana"


def test_whatsapp_retirado_endpoints_410_y_sin_wa_link():
    ana = register()
    for method, path in [
        ("get", "/api/auth/whatsapp-webhook"),
        ("post", "/api/auth/whatsapp-webhook"),
        ("post", "/api/auth/whatsapp-confirm"),
        ("post", "/api/auth/whatsapp-registration-code"),
        ("post", "/api/auth/whatsapp-status"),
        ("get", "/api/auth/whatsapp-verification"),
    ]:
        resp = getattr(client, method)(path, headers=auth_headers(ana["access_token"]),
                                       json={}) if method == "post" else getattr(client, method)(path, headers=auth_headers(ana["access_token"]))
        assert resp.status_code == 410, (path, resp.text)
        assert "Ya no usamos WhatsApp" in resp.text
    # Pedir código solo con WhatsApp: aviso de migración, sin enlace.
    resp = request_code({"whatsapp": "+34600000002"})
    assert resp.status_code == 422
    assert "hola@teamworkz.co" in resp.text
    assert "wa.me" not in resp.text


def test_registro_emite_codigo_recuperacion_y_no_guarda_telefono():
    data = register("ana@correo.com", "+34600000002")
    assert data["account"]["whatsapp"] is None
    assert data["account"]["hasRecoveryCode"] is True
    code = data["recovery_code"]
    assert code.startswith("EVR-")
    # En servidor solo queda el hash.
    engine = acc.get_engine()
    row = acc.find_account_by_id(engine, data["user_id"])
    assert row["recovery_code_hash"] and code not in row["recovery_code_hash"]
    # Reenvío con sesión propia no rota el código en silencio.
    again = client.post("/api/register/contact", headers=auth_headers(data["access_token"]), json={
        "firstName": "Ana", "lastName": "Prueba", "email": "ana@correo.com",
        "dataConsent": True,
    })
    assert again.status_code == 200
    assert "recovery_code" not in again.json()


def test_acceso_con_codigo_recuperacion_rota_el_codigo():
    data = register()
    code = data["recovery_code"]
    resp = client.post("/api/auth/recovery-login", json={
        "email": "ana@correo.com", "recovery_code": code.lower().replace("-", " "),
    })
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["access_token"]
    assert body["recovery_code"] != code
    # El código usado ya no sirve.
    reuse = client.post("/api/auth/recovery-login", json={
        "email": "ana@correo.com", "recovery_code": code,
    })
    assert reuse.status_code == 401
    # El nuevo sí.
    resp2 = client.post("/api/auth/recovery-login", json={
        "email": "ana@correo.com", "recovery_code": body["recovery_code"],
    })
    assert resp2.status_code == 200


def test_codigo_recuperacion_incorrecto_y_limite_intentos():
    code = register()["recovery_code"]
    for _ in range(10):
        resp = client.post("/api/auth/recovery-login", json={
            "email": "ana@correo.com", "recovery_code": "EVR-XXXX-XXXX-XXXX",
        })
        assert resp.status_code == 401
    # Con el límite alcanzado ni el código bueno entra esta hora desde esa conexión.
    blocked = client.post("/api/auth/recovery-login", json={
        "email": "ana@correo.com", "recovery_code": code,
    })
    assert blocked.status_code == 429, blocked.text
    assert "demasiados intentos" in blocked.json()["errors"]["recovery_code"]


def test_regenerar_codigo_recuperacion_invalida_el_anterior():
    data = register()
    old = data["recovery_code"]
    resp = client.post("/api/auth/recovery-code", headers=auth_headers(data["access_token"]), json={})
    assert resp.status_code == 200
    new = resp.json()["recovery_code"]
    assert new != old
    assert client.post("/api/auth/recovery-login", json={
        "email": "ana@correo.com", "recovery_code": old}).status_code == 401
    assert client.post("/api/auth/recovery-login", json={
        "email": "ana@correo.com", "recovery_code": new}).status_code == 200
    # Sin sesión no se regenera.
    assert client.post("/api/auth/recovery-code", json={}).status_code in (401, 403)


def test_migracion_cuenta_solo_whatsapp_anade_correo_con_sesion():
    legacy = seed_legacy_whatsapp_account()
    me = client.get("/api/auth/me", headers=auth_headers(legacy["access_token"]))
    assert me.json()["account"]["needsEmailMigration"] is True
    resp = client.post("/api/register/contact", headers=auth_headers(legacy["access_token"]), json={
        "firstName": "Ana", "lastName": "Prueba", "email": "ana@correo.com",
        "dataConsent": True,
    })
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["user_id"] == legacy["user_id"], "misma cuenta, evaluación conservada"
    assert body["account"]["email"] == "ana@correo.com"
    assert body["account"]["needsEmailMigration"] is False
    # Y ya puede pedir código por correo.
    assert request_code({"email": "ana@correo.com"}).status_code == 200


def test_migracion_no_roba_correo_de_otra_cuenta():
    register("otra@correo.com")
    legacy = seed_legacy_whatsapp_account()
    resp = client.post("/api/register/contact", headers=auth_headers(legacy["access_token"]), json={
        "firstName": "Ana", "lastName": "Prueba", "email": "otra@correo.com",
        "dataConsent": True,
    })
    assert resp.json()["status"] == "codigo_enviado"
    assert "access_token" not in resp.json()


def test_sin_smtp_en_produccion_503(monkeypatch):
    register()
    monkeypatch.setattr(auth_login, "smtp_configured", lambda: False)
    monkeypatch.setattr(acc, "is_development", lambda: False)
    resp = request_code({"email": "ana@correo.com"})
    assert resp.status_code == 503
    assert "dev_code" not in resp.text


def test_ddl_compatible_mysql_tidb():
    """MySQL/TiDB rechaza TEXT en claves sin longitud: el DDL debe usar
    VARCHAR en columnas indexadas y LONGTEXT para JSON en MySQL."""
    ddl = " ".join(acc.table_statements("mysql"))
    assert "TEXT PRIMARY KEY" not in ddl
    assert "TEXT UNIQUE" not in ddl
    assert "VARCHAR(64) PRIMARY KEY" in ddl
    assert "LONGTEXT" in ddl
    assert "INSERT IGNORE" not in ddl
    # Todas las tablas que usa la API se crean solas, también las de informes.
    for table in ("accounts", "login_codes", "account_progress", "users",
                  "employability_reports", "user_consents", "feedback_ia"):
        assert f"CREATE TABLE IF NOT EXISTS {table} " in ddl
    assert "LONGTEXT" not in " ".join(acc.table_statements("sqlite"))


# EV-27: defensa en servidor contra snapshots de otra cuenta y
# tiempo real de espera del límite de códigos.


def _account_id_of(token):
    import jwt as pyjwt

    return pyjwt.decode(token, options={"verify_signature": False})["sub"]


def test_put_progreso_con_session_id_ajeno_422_y_fila_intacta():
    ana = register("ana@correo.com")
    luis = register("luis@correo.com")
    ana_id = _account_id_of(ana["access_token"])
    luis_id = _account_id_of(luis["access_token"])
    ok = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"progress": {"personal": {"sessionId": ana_id, "firstName": "Ana",
                                        "email": "ana@correo.com"},
                           "completedGames": ["g1"]}},
    )
    assert ok.status_code == 200
    # Snapshot de Luis con el token de Ana: nunca se guarda.
    foreign = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"progress": {"personal": {"sessionId": luis_id, "firstName": "Luis"},
                           "completedGames": []}},
    )
    assert foreign.status_code == 422
    mine = client.get("/api/progress", headers=auth_headers(ana["access_token"]))
    assert mine.json()["progress"]["personal"]["firstName"] == "Ana"
    assert mine.json()["progress"]["completedGames"] == ["g1"]


def test_put_progreso_exige_identidad_probada():
    """EV-34: con datos, el PUT exige sessionId exacto y contacto
    coincidente con la cuenta. Sin sessionId, sin contacto o
    solo con informe/CV, se rechaza y la fila queda intacta."""
    ana = register("ana@correo.com")
    ana_id = _account_id_of(ana["access_token"])
    own = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"progress": {"personal": {"sessionId": ana_id, "firstName": "Ana",
                                        "email": "ana@correo.com"}}},
    )
    assert own.status_code == 200
    absent = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"progress": {"personal": {"firstName": "Ana", "email": "ana@correo.com"},
                           "completedGames": ["g1"]}},
    )
    assert absent.status_code == 422, "sin sessionId no se guarda"
    empty = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"progress": {"personal": {"sessionId": "", "firstName": "Ana",
                                        "email": "ana@correo.com"}}},
    )
    assert empty.status_code == 422
    no_contact = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"progress": {"personal": {"sessionId": ana_id, "firstName": "Ana"}}},
    )
    assert no_contact.status_code == 422, "sessionId propio sin contacto no prueba identidad"
    report_only = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"report": {"score": 70}},
    )
    assert report_only.status_code == 422, "un informe sin personal probado no se guarda"
    mine = client.get("/api/progress", headers=auth_headers(ana["access_token"]))
    assert mine.json()["progress"]["personal"]["firstName"] == "Ana"
    assert mine.json()["report"] is None


# EV-33: el servidor tampoco guarda un snapshot cuyo contacto
# contradice el de la cuenta, aunque su sessionId venga sellado
# con el id propio (la cementación que dejó datos de C en la
# fila de A). Y cada token de sesión es único.


def test_put_snapshot_sellado_con_contacto_ajeno_422_y_fila_intacta():
    ana = register("ana@correo.com")
    ana_id = _account_id_of(ana["access_token"])
    ok = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"progress": {"personal": {"sessionId": ana_id, "firstName": "Ana",
                                        "email": "ana@correo.com"}}},
    )
    assert ok.status_code == 200
    # Datos de otra persona sellados con el sessionId de Ana.
    sealed = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"progress": {"personal": {"sessionId": ana_id, "firstName": "Luis",
                                        "whatsapp": "+34600000004"}}},
    )
    assert sealed.status_code == 422
    # Sin sessionId pero con contacto ajeno: también se rechaza.
    absent = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"progress": {"personal": {"firstName": "Luis",
                                        "contactKey": "whatsapp:+34600000004"}}},
    )
    assert absent.status_code == 422
    mine = client.get("/api/progress", headers=auth_headers(ana["access_token"]))
    assert mine.json()["progress"]["personal"]["firstName"] == "Ana"


def test_put_snapshot_que_anade_canal_que_falta_ok():
    # Cuenta antigua solo-WhatsApp: un snapshot con correo (canal
    # que la cuenta aún no tiene, migración) no contradice.
    ana = seed_legacy_whatsapp_account()
    ana_id = _account_id_of(ana["access_token"])
    resp = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"progress": {"personal": {"sessionId": ana_id, "firstName": "Ana",
                                        "email": "ana@correo.com",
                                        "whatsapp": "+34 600 000 002"}}},
    )
    assert resp.status_code == 200


def test_analyze_con_preferencias_ajenas_422():
    """EV-34: el análisis con sesión de cuenta solo acepta las
    preferencias de esa cuenta; unas ajenas no generan ni
    guardan informe bajo esta sesión."""
    import json as _json

    ana = register("ana@correo.com")
    foreign = client.post(
        "/api/analyze", headers=auth_headers(ana["access_token"]),
        data={"game_results": "{}",
              "preferences": _json.dumps({"email": "luis@correo.com", "whatsapp": "",
                                          "fullName": "Luis Prueba"})},
    )
    assert foreign.status_code == 422, foreign.text
    # Con las preferencias propias pasa la identidad; el CV es
    # opcional, así que el informe se genera sin él.
    own = client.post(
        "/api/analyze", headers=auth_headers(ana["access_token"]),
        data={"game_results": "{}",
              "preferences": _json.dumps({"email": "ana@correo.com", "whatsapp": "",
                                          "fullName": "Ana Prueba"})},
    )
    assert own.status_code == 200, own.text
    assert own.json()["report"]["analisis_cv"] is None


def test_export_pdf_exige_sesion_e_informe_de_la_cuenta():
    """EV-34: exportar exige sesión y que la identidad del
    informe sea la de la cuenta."""
    ana = register("ana@correo.com")
    report = {"datos_personales": {"Nombre": "Ana Prueba", "Email": "ana@correo.com"},
              "puntuacion_global": 70}
    ok = client.post("/api/export-pdf", headers=auth_headers(ana["access_token"]),
                     json={"report": report, "candidate_name": "Ana Prueba"})
    assert ok.status_code == 200, ok.text
    foreign_report = {"datos_personales": {"Nombre": "Luis Prueba", "Email": "luis@correo.com"},
                      "puntuacion_global": 70}
    foreign = client.post("/api/export-pdf", headers=auth_headers(ana["access_token"]),
                          json={"report": foreign_report, "candidate_name": "Luis Prueba"})
    assert foreign.status_code == 422, foreign.text
    anonymous = client.post("/api/export-pdf",
                            json={"report": report, "candidate_name": "Ana Prueba"})
    assert anonymous.status_code in (401, 403), anonymous.text


def test_tokens_de_sesion_unicos_en_el_mismo_segundo():
    ana = register("ana@correo.com")
    again = client.post(
        "/api/register/contact", headers=auth_headers(ana["access_token"]),
        json={"firstName": "Ana", "lastName": "Prueba", "email": "ana@correo.com",
              "whatsapp": "", "dataConsent": True},
    )
    assert again.status_code == 200
    assert again.json()["access_token"] != ana["access_token"]


def _seed_login_codes(engine, contact_key, minutes_ago_list):
    now = acc._now()
    with engine.begin() as conn:
        for i, minutes in enumerate(minutes_ago_list):
            created = acc._iso(now - timedelta(minutes=minutes))
            conn.execute(
                text(
                    "INSERT INTO login_codes (id, contact_key, account_id, channel, "
                    "code_hash, expires_at, attempts, used_at, verified_at, created_at, ip) "
                    "VALUES (:id, :ck, 'acc_seed', 'email', 'hash', :exp, 0, NULL, NULL, :created, NULL)"
                ),
                {"id": f"seed-{i}-{minutes}", "ck": contact_key,
                 "exp": acc._iso(now + timedelta(minutes=10)), "created": created},
            )


def _engine():
    return acc._engine  # motor de pruebas instalado por la fixture


def test_limite_codigos_retry_after_real_decrece():
    register("ana@correo.com")
    engine = _engine()
    contact_key = acc.contact_key_for("ana@correo.com")
    # 5 códigos en la ventana; el más antiguo hace 50 minutos.
    _seed_login_codes(engine, contact_key, [50, 40, 30, 20, 10])
    blocked = request_code({"email": "ana@correo.com"})
    assert blocked.status_code == 429
    message = blocked.json()["errors"]["contact"]
    assert message == "Espera 10 minutos antes de pedir otro código."
    # Al envejecer el más antiguo a 58 minutos, la espera baja a 2.
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE login_codes SET created_at = :c WHERE id = 'seed-0-50'"),
            {"c": acc._iso(acc._now() - timedelta(minutes=58))},
        )
    blocked2 = request_code({"email": "ana@correo.com"})
    assert blocked2.status_code == 429
    message2 = blocked2.json()["errors"]["contact"]
    assert message2 == "Espera 2 minutos antes de pedir otro código."


def test_limite_codigos_retry_after_directo():
    register("ana@correo.com")
    engine = _engine()
    contact_key = acc.contact_key_for("ana@correo.com")
    _seed_login_codes(engine, contact_key, [45, 35, 25, 15, 5])
    retry_after = None
    try:
        acc.create_login_code(engine, "acc_seed", contact_key, "email", "")
    except acc.RateLimitError as rl:
        retry_after = rl.retry_after
    assert retry_after is not None, "debe alcanzar el límite"
    # El más antiguo sale de la ventana dentro de ~15 minutos.
    assert 14 * 60 < retry_after <= 15 * 60
    assert auth_login._rate_limit_message(retry_after) == (
        "Espera 15 minutos antes de pedir otro código."
    )
    assert auth_login._rate_limit_message(30) == (
        "Espera 30 segundos antes de pedir otro código."
    )


def test_ev38_motor_se_recupera_tras_fallo_de_inicializacion(monkeypatch, tmp_path):
    """EV-38: un fallo transitorio al crear el motor (arranque en
    frío contra TiDB) no puede envenenar la instancia: la
    siguiente petición reintenta y, si la BD ya responde, entra.
    Antes _engine_ready quedaba True con _engine=None y la
    instancia caliente respondía 503 para siempre (segunda
    cuenta sin verificar nunca, E2E 2026-12-22)."""
    acc._engine = None
    acc._engine_ready = False
    monkeypatch.setenv(
        "DATABASE_URL",
        "mysql+pymysql://u:p@127.0.0.1:9/db?connect_timeout=1",
    )
    monkeypatch.delenv("BACKEND_DATABASE_URL", raising=False)
    assert acc.get_engine() is None
    assert acc._engine_ready is False, "el fallo no se cachea"
    # La BD se recupera: la siguiente llamada inicializa de verdad.
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/ev38.db")
    engine = acc.get_engine()
    assert engine is not None
    assert acc._engine_ready is True
    assert acc.get_engine() is engine


def test_ev39_recuperacion_doble_canal_sustituye_y_limpia_informe_ajeno():
    """EV-39 (E2E 2026-12-22): C tiene correo y WhatsApp, su fila
    guardaba el snapshot de A (con su informe) y el paso 1 se
    envió solo por WhatsApp. El PUT de sustitución debe aceptarse
    por coincidencia de un canal y limpiar el informe/CV ajenos:
    antes report nulo conservaba el informe anterior en la fila.
    """
    c = register(email="prueba-tres@ejemplo.invalid")
    # Cuenta antigua de doble canal: el teléfono ya estaba guardado.
    engine0 = acc.get_engine()
    with engine0.begin() as conn:
        conn.execute(text("UPDATE accounts SET phone = '+34600000004' WHERE id = :id"),
                     {"id": c["user_id"]})
    assert c["account"]["email"] == "prueba-tres@ejemplo.invalid"
    engine = acc.get_engine()
    # Snapshot ajeno sellado con el sessionId de C, con informe de A.
    acc.save_progress(
        engine, c["user_id"],
        progress={"personal": {
            "sessionId": c["user_id"], "firstName": "Prueba Login",
            "email": "", "whatsapp": "+34600000002",
        }, "completedGames": ["toma-decisiones"]},
        cv={"cvFile": {"fileName": "cv-a.pdf", "fileContent": "x"}, "cvAnalysis": None},
        report={"titular": "Prueba Login"},
    )
    # Paso 1 de recuperación solo por WhatsApp (sin correo).
    resp = client.put("/api/progress", headers=auth_headers(c["access_token"]), json={
        "progress": {"personal": {
            "sessionId": c["user_id"], "contactKey": "whatsapp:+34600000004",
            "firstName": "Prueba Tres", "lastName": "E2E",
            "email": "", "whatsapp": "+34600000004",
        }, "completedGames": []},
        "cv": {"cvFile": None, "cvAnalysis": None},
        "report": None,
    })
    assert resp.status_code == 200, resp.text
    got = client.get("/api/progress", headers=auth_headers(c["access_token"]))
    assert got.status_code == 200
    body = got.json()
    assert body["progress"]["personal"]["firstName"] == "Prueba Tres"
    assert body["report"] is None, "el informe ajeno no sobrevive a la sustitución"
    assert body["cv"] == {"cvFile": None, "cvAnalysis": None}
    # El guardado parcial de /api/analyze (solo informe) sigue
    # fusionando sin tocar el progreso.
    acc.save_progress(engine, c["user_id"], report={"titular": "Prueba Tres"})
    body = client.get("/api/progress", headers=auth_headers(c["access_token"])).json()
    assert body["report"] == {"titular": "Prueba Tres"}
    assert body["progress"]["personal"]["firstName"] == "Prueba Tres"


def test_ev40_respuestas_api_sin_cache():
    """EV-40: ninguna respuesta de la API se cachea.

    vercel.json aplicaba «public, max-age=3600, s-maxage=3600» a
    /(.*), incluidas las rutas /api: el navegador servía el
    GET /api/progress de una cuenta a la siguiente sesión en el
    mismo dispositivo (clave de caché = URL, no el token) y,
    tras recuperarse C, A recibió el snapshot cacheado de C y
    cayó en falsa recuperación con su fila intacta (E2E
    2026-12-22). La API garantiza no-store por sí misma y
    vercel.json ya excluye /api de la cabecera pública.
    """
    import json as _json
    ana = register()
    for path in ("/api/auth/me", "/api/progress"):
        resp = client.get(path, headers=auth_headers(ana["access_token"]))
        assert resp.status_code == 200, (path, resp.text)
        assert resp.headers.get("cache-control") == "no-store", path
        assert "Authorization" in (resp.headers.get("vary") or ""), path
    # vercel.json: la cabecera pública no alcanza /api y /api
    # tiene su propia regla no-store.
    vercel = _json.loads(open(os.path.join(
        os.path.dirname(__file__), "..", "vercel.json")).read())
    for rule in vercel["headers"]:
        cache = [h["value"] for h in rule["headers"]
                 if h["key"].lower() == "cache-control"]
        if cache and "public" in cache[0] and "immutable" not in cache[0]:
            assert "api" in rule["source"], rule["source"]
    api_rules = [r for r in vercel["headers"] if r["source"].startswith("/api/")]
    assert api_rules and any(
        h["key"].lower() == "cache-control" and h["value"] == "no-store"
        for h in api_rules[0]["headers"])


def test_valoraciones_solo_para_el_equipo_con_correo_probado(fresh_db):
    persona = register("persona@correo.com")
    enviado = client.post("/api/informe-ia/feedback", json={"rating": "Sí", "comment": "Me ha servido"},
                          headers=auth_headers(persona["access_token"]))
    assert enviado.status_code == 200, enviado.text
    url = "/api/informe-ia/comentarios"
    assert client.get(url).status_code == 401
    assert client.get(url, headers=auth_headers(persona["access_token"])).status_code == 403
    parecido = register("otra@noteamworkz.co")
    assert client.get(url, headers=auth_headers(parecido["access_token"])).status_code == 403

    equipo = register("ester@teamworkz.co")
    ok = client.get(url, headers=auth_headers(equipo["access_token"]))
    assert ok.status_code == 200, ok.text
    assert [set(c) for c in ok.json()["comentarios"]] == [{"fecha", "valoracion", "comentario"}]
    assert "persona@correo.com" not in ok.text

    with acc.get_engine().begin() as conn:
        conn.execute(text("UPDATE accounts SET email_verified_at = NULL WHERE email = 'ester@teamworkz.co'"))
    assert client.get(url, headers=auth_headers(equipo["access_token"])).status_code == 403
