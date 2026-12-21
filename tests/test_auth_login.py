"""EV-15: login sin contraseña por código (correo y WhatsApp)."""
import os
import sys
from datetime import datetime, timedelta, timezone

os.environ.setdefault("SECRET_KEY", "test-secret-key-for-local-tests-only")
os.environ["APP_ENV"] = "development"
os.environ["ADMIN_TOKEN"] = "test-admin-token"
os.environ["VITE_TEAMWORKZ_WHATSAPP"] = "34600000000"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.pool import StaticPool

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
    assert resp.status_code == 200, resp.text
    return resp.json()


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
    assert body["existing"] is True
    assert body["access_token"] is None
    assert body["account"] is None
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
                                  "personal": {"completed": False}}})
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
    assert progress.json()["progress"]["personal"] == {"completed": False}


def test_registro_segunda_cuenta_tras_la_primera():
    """EV-23: B tras A es otra cuenta, nueva y sin progreso."""
    ana = register("ana@correo.com")
    client.put("/api/progress", headers=auth_headers(ana["access_token"]),
               json={"progress": {"completedGames": ["g1"]}})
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
        row = conn.execute(text("SELECT code_hash FROM login_codes")).fetchone()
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
                     json={"progress": {"completedGames": ["g1"]}, "report": {"score": 70}})
    assert put.status_code == 200
    mine = client.get("/api/progress", headers=auth_headers(ana["access_token"]))
    assert mine.json()["progress"] == {"completedGames": ["g1"]}
    other = client.get("/api/progress", headers=auth_headers(luis["access_token"]))
    assert other.json()["progress"] is None
    assert other.json()["report"] is None


def test_borrar_datos_de_la_cuenta():
    ana = register()
    client.put("/api/progress", headers=auth_headers(ana["access_token"]),
               json={"progress": {"x": 1}})
    deleted = client.delete("/api/account/data", headers=auth_headers(ana["access_token"]))
    assert deleted.status_code == 200
    after = client.get("/api/progress", headers=auth_headers(ana["access_token"]))
    assert after.json()["progress"] is None
    # La cuenta sigue existiendo (queda vacía).
    me = client.get("/api/auth/me", headers=auth_headers(ana["access_token"]))
    assert me.status_code == 200


def test_whatsapp_confirmacion_manual_y_estado():
    register(email="", whatsapp="+34611111111")
    resp = request_code({"whatsapp": "+34611111111"})
    assert resp.status_code == 200
    wa_link = resp.json()["wa_link"]
    assert wa_link.startswith("https://wa.me/34600000000?text=")
    code = wa_link.rsplit("%20", 1)[-1] if "%20" in wa_link else wa_link[-6:]
    code = "".join(ch for ch in code if ch.isdigit())[-6:]
    # Sin token admin no se confirma.
    denied = client.post("/api/auth/whatsapp-confirm",
                         json={"whatsapp": "+34611111111", "code": code})
    assert denied.status_code == 403
    # Estado antes de confirmar.
    before = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34611111111"})
    assert before.json()["verified"] is False
    # Confirmación del equipo con el código recibido.
    confirmed = client.post(
        "/api/auth/whatsapp-confirm",
        headers={"X-Admin-Token": "test-admin-token"},
        json={"whatsapp": "+34611111111", "code": code},
    )
    assert confirmed.status_code == 200, confirmed.text
    after = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34611111111"})
    assert after.json()["verified"] is True
    assert after.json()["account"]["whatsapp"] == "+34611111111"
    # El código verificado se canjea una sola vez.
    again = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34611111111"})
    assert again.json()["verified"] is False


def test_whatsapp_webhook_verifica_mensaje():
    register(email="", whatsapp="+34622222222")
    resp = request_code({"whatsapp": "+34622222222"})
    wa_link = resp.json()["wa_link"]
    code = "".join(ch for ch in wa_link if ch.isdigit())[-6:]
    payload = {"entry": [{"changes": [{"value": {"messages": [
        {"from": "34622222222", "text": {"body": f"Mi código EvaluaTE es {code}"}}
    ]}}]}]}
    hook = client.post("/api/auth/whatsapp-webhook", json=payload)
    assert hook.status_code == 200
    status = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34622222222"})
    assert status.json()["verified"] is True


def _registration_code(token):
    resp = client.post("/api/auth/whatsapp-registration-code",
                       headers=auth_headers(token))
    assert resp.status_code == 200, resp.text
    return resp.json()["code"]


def test_codigo_registro_ev_confirmacion_equipo():
    """EV-26: el equipo confirma el código de registro «EV-XXXXXX»
    de ese número por el mismo endpoint que el de acceso."""
    ana = register(email="", whatsapp="+34633333333")
    code = _registration_code(ana["access_token"])
    assert code.startswith("EV-") and len(code) == 9
    # Estado antes de confirmar.
    before = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34633333333"})
    assert before.json()["verified"] is False
    # El mismo código con otro número no verifica nada.
    wrong_number = client.post(
        "/api/auth/whatsapp-confirm",
        headers={"X-Admin-Token": "test-admin-token"},
        json={"whatsapp": "+34699999999", "code": code},
    )
    assert wrong_number.status_code == 401
    # Confirmación del equipo: acepta minúsculas y sin guion al pegar.
    confirmed = client.post(
        "/api/auth/whatsapp-confirm",
        headers={"X-Admin-Token": "test-admin-token"},
        json={"whatsapp": "+34633333333", "code": code.lower().replace("-", "")},
    )
    assert confirmed.status_code == 200, confirmed.text
    after = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34633333333"})
    assert after.json()["verified"] is True
    assert after.json()["account"]["whatsapp"] == "+34633333333"
    # El código verificado se canjea una sola vez.
    again = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34633333333"})
    assert again.json()["verified"] is False


def test_codigo_registro_ev_caducado_no_confirma():
    """EV-26: el código de registro caduca igual que el de acceso."""
    ana = register(email="", whatsapp="+34644444444")
    code = _registration_code(ana["access_token"])
    engine = acc.get_engine()
    past = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    with engine.begin() as conn:
        conn.execute(text("UPDATE login_codes SET expires_at = :p"), {"p": past})
    resp = client.post(
        "/api/auth/whatsapp-confirm",
        headers={"X-Admin-Token": "test-admin-token"},
        json={"whatsapp": "+34644444444", "code": code},
    )
    assert resp.status_code == 401


def test_codigo_registro_ev_webhook_verifica_mensaje():
    """EV-26: el webhook también reconoce el código de registro
    dentro del mensaje completo (sin confundir «EvaluaTE»)."""
    ana = register(email="", whatsapp="+34655555555")
    code = _registration_code(ana["access_token"])
    payload = {"entry": [{"changes": [{"value": {"messages": [
        {"from": "34655555555",
         "text": {"body": f"Hola, soy la persona que se acaba de registrar en EvaluaTE. Mi código de confirmación es {code}."}}
    ]}}]}]}
    hook = client.post("/api/auth/whatsapp-webhook", json=payload)
    assert hook.status_code == 200
    status = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34655555555"})
    assert status.json()["verified"] is True


def test_codigo_registro_requiere_sesion_y_whatsapp():
    """EV-26: sin sesión de cuenta no hay código; sin WhatsApp, 422."""
    denied = client.post("/api/auth/whatsapp-registration-code")
    assert denied.status_code == 401
    ana = register()  # solo correo
    resp = client.post("/api/auth/whatsapp-registration-code",
                       headers=auth_headers(ana["access_token"]))
    assert resp.status_code == 422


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
    executed = []

    class FakeConn:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def execute(self, stmt):
            executed.append(str(stmt))

    class FakeEngine:
        class dialect:
            name = "mysql"

        def begin(self):
            return FakeConn()

    acc._ensure_tables(FakeEngine())
    ddl = " ".join(executed)
    assert "TEXT PRIMARY KEY" not in ddl
    assert "TEXT UNIQUE" not in ddl
    assert "VARCHAR(64) PRIMARY KEY" in ddl
    assert "LONGTEXT" in ddl
