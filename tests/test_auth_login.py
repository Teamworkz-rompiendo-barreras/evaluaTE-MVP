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
    after = client.get("/api/progress", headers=auth_headers(ana["access_token"]))
    assert after.json()["progress"] is None
    # La cuenta sigue existiendo (queda vacía).
    me = client.get("/api/auth/me", headers=auth_headers(ana["access_token"]))
    assert me.status_code == 200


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
    after = client.get("/api/progress", headers=auth_headers(ana["access_token"]))
    assert after.json()["progress"] is None, "la fila borrada no se recrea"
    # Acceso nuevo (código por correo): token distinto, guarda bien.
    # (Un JWT emitido en el mismo segundo sería idéntico al borrado.)
    import time

    time.sleep(1.05)
    request_code({"email": "ana@correo.com"})
    # El código llega por el envío simulado del fixture vía dev_code.
    resp = request_code({"email": "ana@correo.com"})
    code = resp.json().get("dev_code")
    if not code:
        # Sin dev_code, el reenvío del paso 1 con sesión emite token nuevo.
        resend = client.post(
            "/api/register/contact",
            headers=auth_headers(ana["access_token"]),
            json={"firstName": "Ana", "lastName": "Prueba", "email": "ana@correo.com",
                  "whatsapp": "", "dataConsent": True},
        )
        assert resend.status_code == 200, resend.text
        new_token = resend.json()["access_token"]
    else:
        verified = verify({"email": "ana@correo.com", "code": code})
        assert verified.status_code == 200, verified.text
        new_token = verified.json()["access_token"]
    assert new_token != ana["access_token"]
    saved = client.put("/api/progress", headers=auth_headers(new_token),
                       json={"progress": {"personal": {"sessionId": ana["user_id"], "email": "ana@correo.com",
                                                       "firstName": "Ana"}}})
    assert saved.status_code == 200, saved.text
    mine = client.get("/api/progress", headers=auth_headers(new_token))
    assert mine.json()["progress"]["personal"]["firstName"] == "Ana"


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


def _confirm_whatsapp(whatsapp, code):
    resp = client.post(
        "/api/auth/whatsapp-confirm",
        headers={"X-Admin-Token": "test-admin-token"},
        json={"whatsapp": whatsapp, "code": code},
    )
    assert resp.status_code == 200, resp.text
    return resp


def _login_code_from_link(whatsapp):
    resp = request_code({"whatsapp": whatsapp})
    assert resp.status_code == 200, resp.text
    return "".join(ch for ch in resp.json()["wa_link"] if ch.isdigit())[-6:]


def test_ev31_marca_persistente_tras_confirmar_ev():
    """EV-31: confirmar el EV- deja la marca en la cuenta; el
    endpoint autenticado la devuelve sin consumir códigos y sigue
    confirmada tras el canje por whatsapp-status."""
    ana = register(email="", whatsapp="+34666666666")
    token = ana["access_token"]
    before = client.get("/api/auth/whatsapp-verification", headers=auth_headers(token))
    assert before.json()["verified"] is False
    code = _registration_code(token)
    _confirm_whatsapp("+34666666666", code)
    after = client.get("/api/auth/whatsapp-verification", headers=auth_headers(token))
    assert after.json()["verified"] is True
    assert after.json()["whatsapp"] == "+34666666666"
    assert after.json()["verified_at"]
    # Consultar no consume: el canje sigue disponible una vez.
    again = client.get("/api/auth/whatsapp-verification", headers=auth_headers(token))
    assert again.json()["verified"] is True
    status = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34666666666"})
    assert status.json()["verified"] is True
    assert "access_token" not in status.json()
    # Tras el canje, la marca persistente sigue confirmada.
    final = client.get("/api/auth/whatsapp-verification", headers=auth_headers(token))
    assert final.json()["verified"] is True
    me = client.get("/api/auth/me", headers=auth_headers(token))
    assert me.json()["account"]["whatsappVerified"] is True


def test_ev31_verification_requiere_sesion():
    denied = client.get("/api/auth/whatsapp-verification")
    assert denied.status_code == 401


def test_ev31_codigo_acceso_no_deja_huerfano_ev_verificado():
    """EV-31: emitir un código de acceso después de verificar el
    EV- no borra la verificación del registro (finalidades
    separadas), y el acceso sigue canjeándose con su código."""
    ana = register(email="", whatsapp="+34677777777")
    token = ana["access_token"]
    ev_code = _registration_code(token)
    _confirm_whatsapp("+34677777777", ev_code)
    # Código de acceso nuevo: no sustituye al EV- verificado.
    login_code = _login_code_from_link("+34677777777")
    verification = client.get("/api/auth/whatsapp-verification", headers=auth_headers(token))
    assert verification.json()["verified"] is True
    status = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34677777777"})
    assert status.json()["verified"] is True
    assert "access_token" not in status.json()
    # El código de acceso sigue vigente tras canjear el EV-.
    _confirm_whatsapp("+34677777777", login_code)
    login_status = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34677777777"})
    assert login_status.json()["verified"] is True
    assert login_status.json()["access_token"]


def test_ev31_espera_reenvio_por_finalidad():
    """EV-31: la espera de 60 s no bloquea el EV- tras un código de
    acceso (antes el 429 dejaba la pantalla en «no disponible»)."""
    ana = register(email="", whatsapp="+34688888888")
    _login_code_from_link("+34688888888")
    # Sin esperar 60 s, el EV- se emite porque es otra finalidad.
    code = _registration_code(ana["access_token"])
    assert code.startswith("EV-")
    # La espera sí aplica dentro de la misma finalidad.
    resp = client.post("/api/auth/whatsapp-registration-code",
                       headers=auth_headers(ana["access_token"]))
    assert resp.status_code == 429


def test_ev31_cambio_de_numero_reinicia_marca():
    """EV-31: si la cuenta cambia su WhatsApp, la marca del número
    anterior no se hereda."""
    ana = register(email="ana@correo.com", whatsapp="+34699999998")
    token = ana["access_token"]
    code = _registration_code(token)
    _confirm_whatsapp("+34699999998", code)
    before = client.get("/api/auth/whatsapp-verification", headers=auth_headers(token))
    assert before.json()["verified"] is True
    # La propia cuenta corrige su número desde el registro con sesión.
    resp = client.post("/api/register/contact", headers=auth_headers(token), json={
        "firstName": "Ana", "lastName": "Prueba", "email": "ana@correo.com",
        "whatsapp": "+34699999997", "dataConsent": True,
    })
    assert resp.status_code == 200, resp.text
    after = client.get("/api/auth/whatsapp-verification", headers=auth_headers(token))
    assert after.json()["whatsapp"] == "+34699999997"
    assert after.json()["verified"] is False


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
    ana = register("ana@correo.com", "+34600000002")
    ana_id = _account_id_of(ana["access_token"])
    ok = client.put(
        "/api/progress", headers=auth_headers(ana["access_token"]),
        json={"progress": {"personal": {"sessionId": ana_id, "firstName": "Ana",
                                        "whatsapp": "+34600000002"}}},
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
    # Cuenta solo con WhatsApp: un snapshot con correo (canal que
    # la cuenta aún no tiene) no contradice y se guarda.
    ana = register("", "+34600000002")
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
    # Con las preferencias propias pasa la identidad (falla después
    # por falta de PDF, no por identidad).
    own = client.post(
        "/api/analyze", headers=auth_headers(ana["access_token"]),
        data={"game_results": "{}",
              "preferences": _json.dumps({"email": "ana@correo.com", "whatsapp": "",
                                          "fullName": "Ana Prueba"})},
    )
    assert own.status_code == 400, own.text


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


def test_whatsapp_verification_devuelve_el_numero_de_la_sesion():
    """EV-34: whatsapp-verification devuelve el número de la
    cuenta del token, nunca el de otra."""
    register(email="", whatsapp="+34611111111")
    resp = request_code({"whatsapp": "+34611111111"})
    code = resp.json()["wa_link"].rsplit("%20", 1)[-1]
    confirm = client.post(
        "/api/auth/whatsapp-confirm",
        headers={"X-Admin-Token": "test-admin-token"},
        json={"whatsapp": "+34611111111", "code": code},
    )
    assert confirm.status_code == 200, confirm.text
    status = client.post("/api/auth/whatsapp-status", json={"whatsapp": "+34611111111"})
    token = status.json()["access_token"]
    verification = client.get("/api/auth/whatsapp-verification", headers=auth_headers(token))
    assert verification.status_code == 200
    assert verification.json()["verified"] is True
    assert verification.json()["whatsapp"] == "+34611111111"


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
    contact_key = acc.contact_key_for("ana@correo.com", "")
    # 5 códigos en la ventana; el más antiguo hace 50 minutos.
    _seed_login_codes(engine, contact_key, [50, 40, 30, 20, 10])
    blocked = request_code({"email": "ana@correo.com"})
    assert blocked.status_code == 429
    message = blocked.json()["detail"]["errors"]["contact"]
    assert message == "Espera 10 minutos antes de pedir otro código."
    # Al envejecer el más antiguo a 58 minutos, la espera baja a 2.
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE login_codes SET created_at = :c WHERE id = 'seed-0-50'"),
            {"c": acc._iso(acc._now() - timedelta(minutes=58))},
        )
    blocked2 = request_code({"email": "ana@correo.com"})
    assert blocked2.status_code == 429
    message2 = blocked2.json()["detail"]["errors"]["contact"]
    assert message2 == "Espera 2 minutos antes de pedir otro código."


def test_limite_codigos_retry_after_directo():
    register("ana@correo.com")
    engine = _engine()
    contact_key = acc.contact_key_for("ana@correo.com", "")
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
    c = register(email="prueba-tres@ejemplo.invalid", whatsapp="+34600000004")
    assert c["account"]["email"] == "prueba-tres@ejemplo.invalid"
    assert c["account"]["whatsapp"] == "+34600000004"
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
    for path in ("/api/auth/me", "/api/progress",
                 "/api/auth/whatsapp-verification"):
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
