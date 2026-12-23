"""Defectos de la revisión independiente: versiones del progreso, cierre
de sesiones, límites, borrado, validación de entradas y esquema."""
import inspect
import json
import logging
import os
import re
import time
from datetime import timedelta
from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from reportlab.pdfgen import canvas
from sqlalchemy import create_engine, event, inspect as sa_inspect, text
from sqlalchemy.pool import StaticPool

from conftest import finish_registration
from backend import accounts as acc
from backend import auth_login
from backend import cv_structure_analyzer as cv
from backend import report_engine
from backend.auth import create_access_token
from backend.errors import INTERNAL
from backend.main import app

client = TestClient(app)
EMAIL = "ana@correo.com"
ROOT = os.path.join(os.path.dirname(__file__), "..")


def memory_engine():
    return create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)


@pytest.fixture(autouse=True)
def fresh_db(monkeypatch):
    acc.reset_engine_for_tests(memory_engine())
    sent = []
    monkeypatch.setattr(auth_login, "send_login_code_email", lambda to, code: sent.append((to, code)))
    monkeypatch.setattr(auth_login, "smtp_configured", lambda: True)
    return sent


def bearer(token, ip=None):
    headers = {"Authorization": f"Bearer {token}"}
    if ip:
        headers["X-Forwarded-For"] = ip
    return headers


def register(email=EMAIL, ip=None, token=None, **extra):
    headers = {"X-Forwarded-For": ip} if ip else {}
    if token:
        headers.update(bearer(token))
    return finish_registration(client, client.post(
        "/api/register/contact", headers=headers,
        json={"firstName": "Ana", "lastName": "Prueba", "email": email, "dataConsent": True, **extra},
    ), email)


def personal(account_id, email=EMAIL, **extra):
    return {"progress": {"personal": {"sessionId": account_id, "email": email, "firstName": "Ana", **extra}}}


def save(ana, token=None, **extra):
    return client.put("/api/progress", headers=bearer(token or ana["access_token"]),
                      json={**personal(ana["user_id"]), **extra})


def analyze(token, prefs=None, games=None, raw_prefs=None):
    return client.post(
        "/api/analyze", headers=bearer(token),
        data={"game_results": json.dumps(games or {}),
              "preferences": raw_prefs if raw_prefs is not None
              else json.dumps(prefs or {"email": EMAIL, "fullName": "Ana Prueba"})},
    )


def login_with_code(email=EMAIL):
    """Entra con un código por correo. El primer acceso de una cuenta
    prueba el correo y cierra la sesión que dio el registro."""
    with acc.get_engine().begin() as conn:  # sin espera de reenvío entre accesos
        conn.execute(text("UPDATE login_codes SET created_at = '2026-01-01T00:00:00+00:00' WHERE channel = 'email'"))
    code = client.post("/api/auth/request-code", json={"email": email}).json()["dev_code"]
    resp = client.post("/api/auth/verify-code", json={"email": email, "code": code})
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


def seed_legacy_whatsapp_account(phone="+34600000002"):
    account_id = "acc_antigua0001"
    with acc.get_engine().begin() as conn:
        conn.execute(
            text("INSERT INTO accounts (id, email, phone, first_name, last_name, created_at) "
                 "VALUES (:id, NULL, :phone, 'Ana', 'Prueba', '2026-12-20T00:00:00+00:00')"),
            {"id": account_id, "phone": phone},
        )
    token = create_access_token(data={"sub": account_id, "type": "account"}, expires_delta=timedelta(days=7))
    return {"user_id": account_id, "access_token": token}


def seed_codes(contact_key, count, ip=None, attempts=0, minutes_ago=30):
    """Códigos ya pedidos, sin pasar por la API."""
    now = acc._now()
    with acc.get_engine().begin() as conn:
        for index in range(count):
            acc._insert_code_row(conn, f"sembrado-{contact_key}-{index}", contact_key, "acc_x", "email", "hash",
                                 now - timedelta(minutes=minutes_ago, seconds=index), ip)
        conn.execute(text("UPDATE login_codes SET attempts = :a WHERE contact_key = :ck"),
                     {"a": attempts, "ck": contact_key})


# ---------------------------------------------------------------------------
# Contrato del progreso: versión y escritura condicionada
# ---------------------------------------------------------------------------

def test_el_progreso_lleva_una_version_que_sube_en_cada_escritura():
    ana = register().json()
    empty = client.get("/api/progress", headers=bearer(ana["access_token"])).json()
    assert empty["version"] == 0 and empty["updated_at"] is None
    first = save(ana)
    assert first.status_code == 200, first.text
    assert first.json()["status"] == "guardado" and first.json()["version"] == 1
    second = save(ana).json()
    assert second["version"] == 2, "dos escrituras seguidas nunca comparten versión"
    stored = client.get("/api/progress", headers=bearer(ana["access_token"])).json()
    assert stored["version"] == 2 and stored["updated_at"] == second["updated_at"]
    assert isinstance(stored["updated_at"], str)


def test_guardar_con_la_version_de_partida_correcta_escribe_y_con_otra_da_409():
    ana = register().json()
    assert save(ana, base_version=0).json()["version"] == 1, "sin fila guardada la versión es 0"
    assert save(ana, base_version=1).json()["version"] == 2
    stale = client.put("/api/progress", headers=bearer(ana["access_token"]),
                       json={**personal(ana["user_id"], firstName="Otra pestaña"), "base_version": 1})
    assert stale.status_code == 409
    assert stale.json() == {"detail": "Hay cambios más nuevos guardados en tu cuenta.", "version": 2}
    stored = client.get("/api/progress", headers=bearer(ana["access_token"])).json()
    assert stored["version"] == 2 and stored["progress"]["personal"]["firstName"] == "Ana", "no se escribe nada"
    # Sin versión de partida, o con null, se escribe como siempre.
    assert save(ana).json()["version"] == 3
    assert save(ana, base_version=None).json()["version"] == 4


def test_la_version_de_partida_de_una_fila_que_no_existe_solo_puede_ser_cero():
    ana = register().json()
    resp = save(ana, base_version=3)
    assert resp.status_code == 409 and resp.json()["version"] == 0
    assert client.get("/api/progress", headers=bearer(ana["access_token"])).json()["progress"] is None


def test_una_version_de_partida_que_no_es_un_entero_da_422():
    ana = register().json()
    for wrong in ("1", 1.5, True, [1]):
        resp = save(ana, base_version=wrong)
        assert resp.status_code == 422, wrong
        assert "base_version" in resp.json()["errors"]


def test_dos_dispositivos_con_la_misma_version_de_partida_solo_escribe_uno():
    ana = register().json()
    engine = acc.get_engine()
    acc.save_progress(engine, ana["user_id"], progress={"paso": 1})
    assert acc.save_progress(engine, ana["user_id"], progress={"paso": 2}, base_version=1)["version"] == 2
    with pytest.raises(acc.ProgressConflict) as conflict:
        acc.save_progress(engine, ana["user_id"], progress={"paso": 3}, base_version=1)
    assert conflict.value.version == 2
    assert acc.get_progress(engine, ana["user_id"])["progress"] == {"paso": 2}


def test_el_informe_devuelve_la_version_con_la_que_queda_guardado():
    ana = register().json()
    save(ana)
    resp = analyze(ana["access_token"])
    assert resp.status_code == 200, resp.text
    assert resp.json()["version"] == 2
    assert save(ana, base_version=2).status_code == 200


# ---------------------------------------------------------------------------
# Sesiones: cierre, borrado y recuperación
# ---------------------------------------------------------------------------

def test_cerrar_sesion_invalida_todos_los_tokens_de_la_cuenta():
    register()
    first, second = login_with_code(), login_with_code()
    assert client.get("/api/auth/me", headers=bearer(second)).status_code == 200
    resp = client.post("/api/auth/logout", headers=bearer(first))
    assert resp.status_code == 200 and resp.json() == {"status": "sesion_cerrada"}
    for token in (first, second):
        assert client.get("/api/auth/me", headers=bearer(token)).status_code == 401
    # Y se puede volver a entrar.
    assert client.get("/api/auth/me", headers=bearer(login_with_code())).status_code == 200


def test_cerrar_sesion_nunca_falla(monkeypatch):
    for headers in ({}, {"Authorization": "Bearer no-es-un-token"}, {"Authorization": "Basic abc"}):
        resp = client.post("/api/auth/logout", headers=headers)
        assert resp.status_code == 200 and resp.json() == {"status": "sesion_cerrada"}
    ana = register().json()
    monkeypatch.setattr(acc, "get_engine", lambda: None)
    assert client.post("/api/auth/logout", headers=bearer(ana["access_token"])).status_code == 200


def test_una_sesion_anterior_al_borrado_no_guarda_ni_genera_informe():
    ana = register().json()
    first, second = login_with_code(), login_with_code()
    assert save(ana, token=first).status_code == 200
    assert client.delete("/api/account/data", headers=bearer(first)).status_code == 200
    for token in (first, second):
        late_save = save(ana, token=token)
        assert late_save.status_code == 409, late_save.text
        assert "tras el borrado" in late_save.json()["errors"]["progress"]
        late_report = analyze(token)
        assert late_report.status_code == 409, late_report.text
        assert "tras el borrado" in late_report.json()["detail"]
        # En el resto de rutas es una sesión que ya no vale.
        assert client.get("/api/progress", headers=bearer(token)).status_code == 401
    with acc.get_engine().connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM account_progress")).scalar() == 0
        assert conn.execute(text("SELECT COUNT(*) FROM employability_reports")).scalar() == 0


def test_una_sesion_cerrada_sin_borrado_da_401_tambien_al_guardar():
    ana = register().json()
    client.post("/api/auth/logout", headers=bearer(ana["access_token"]))
    assert save(ana).status_code == 401
    assert analyze(ana["access_token"]).status_code == 401


def test_entrar_con_el_codigo_de_recuperacion_cierra_las_sesiones_anteriores():
    ana = register().json()
    resp = client.post("/api/auth/recovery-login", json={"email": EMAIL, "recovery_code": ana["recovery_code"]})
    assert resp.status_code == 200, resp.text
    new_token = resp.json()["access_token"]
    assert client.get("/api/auth/me", headers=bearer(ana["access_token"])).status_code == 401
    assert client.get("/api/auth/me", headers=bearer(new_token)).status_code == 200
    # Con la sesión nueva se puede seguir regenerando el código.
    rotated = client.post("/api/auth/recovery-code", headers=bearer(new_token))
    assert rotated.status_code == 200 and rotated.json()["recovery_code"].startswith("EVR-")
    assert client.get("/api/auth/me", headers=bearer(new_token)).status_code == 200


# ---------------------------------------------------------------------------
# Borrado de datos
# ---------------------------------------------------------------------------

def test_si_el_borrado_falla_no_se_borra_nada_y_se_dice():
    ana = register().json()
    save(ana)
    with acc.get_engine().begin() as conn:
        conn.execute(text("INSERT INTO employability_reports (id, user_id, report_json) VALUES ('r1', :u, '{}')"),
                     {"u": ana["user_id"]})
        conn.execute(text("DROP TABLE feedback_ia"))
    resp = client.delete("/api/account/data", headers=bearer(ana["access_token"]))
    assert resp.status_code == 503
    assert "no se ha borrado nada" in resp.json()["detail"]
    assert "datos_borrados" not in resp.text
    with acc.get_engine().connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM employability_reports")).scalar() == 1
        assert conn.execute(text("SELECT COUNT(*) FROM account_progress")).scalar() == 1
        assert conn.execute(text("SELECT first_name FROM accounts")).scalar() == "Ana"
    # La sesión sigue abierta para poder reintentarlo.
    assert client.get("/api/auth/me", headers=bearer(ana["access_token"])).status_code == 200


# ---------------------------------------------------------------------------
# Registro: límite por conexión, consentimiento y código de recuperación
# ---------------------------------------------------------------------------

def test_el_registro_tiene_limite_por_ip_y_la_cuenta_existente_tambien_cuenta(monkeypatch):
    monkeypatch.setattr(acc, "MAX_REGISTRATIONS_PER_IP_HOUR", 3)
    ip = "203.0.113.7"
    assert register("uno@correo.com", ip=ip).json()["status"] == "registrado"
    assert register("dos@correo.com", ip=ip).json()["status"] == "registrado"
    # Una cuenta que ya existe recibe la misma respuesta que una nueva.
    assert client.post("/api/register/contact", headers={"X-Forwarded-For": ip}, json={
        "firstName": "Ana", "lastName": "Prueba", "email": "uno@correo.com", "dataConsent": True,
    }).json()["status"] == "codigo_enviado"
    blocked = register("tres@correo.com", ip=ip)
    assert blocked.status_code == 429
    assert blocked.json()["errors"]["contact"].startswith("Has hecho demasiados intentos. Espera ")
    assert acc.find_account_by_email(acc.get_engine(), "tres@correo.com") is None
    # Un formulario con errores no gasta intentos y otra conexión no se ve afectada.
    assert register("tres@correo.com", ip="203.0.113.8").status_code == 200
    # Pasada la espera entre códigos, se puede pedir otro desde esa IP.
    with acc.get_engine().begin() as conn:
        conn.execute(text("DELETE FROM login_codes"))
    resp = client.post("/api/auth/request-code", json={"email": "uno@correo.com"},
                       headers={"X-Forwarded-For": ip})
    assert resp.status_code == 200


def test_un_registro_con_errores_no_gasta_el_limite(monkeypatch):
    monkeypatch.setattr(acc, "MAX_REGISTRATIONS_PER_IP_HOUR", 1)
    for _ in range(3):
        assert register("no-es-un-correo").status_code == 422
    assert register().status_code == 200


def test_el_consentimiento_se_guarda_al_crear_la_cuenta(monkeypatch):
    monkeypatch.setenv("PRIVACY_VERSION", "2026-12")
    ana = register().json()
    register(token=ana["access_token"])  # reenviar el formulario no lo duplica
    with acc.get_engine().connect() as conn:
        rows = conn.execute(text(
            "SELECT user_id, data_consent, gdpr_consent, consent_version, consent_ts FROM user_consents"
        )).fetchall()
    assert len(rows) == 1
    user_id, data_consent, gdpr_consent, version, moment = rows[0]
    assert (user_id, data_consent, gdpr_consent, version) == (ana["user_id"], 1, 0, "2026-12")
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", moment)


def test_si_falla_el_codigo_de_recuperacion_el_registro_entrega_la_sesion(monkeypatch):
    real_issue = acc.issue_recovery_code

    def boom(*args, **kwargs):
        raise RuntimeError("base caída")

    monkeypatch.setattr(acc, "issue_recovery_code", boom)
    resp = register()
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "registrado" and body["access_token"] and body.get("recovery_code") is None
    assert body["account"]["hasRecoveryCode"] is False
    # La web puede pedirlo después con su sesión.
    monkeypatch.setattr(acc, "issue_recovery_code", real_issue)
    later = client.post("/api/auth/recovery-code", headers=bearer(body["access_token"]))
    assert later.status_code == 200 and later.json()["recovery_code"].startswith("EVR-")


# ---------------------------------------------------------------------------
# Códigos de acceso y de recuperación: límites
# ---------------------------------------------------------------------------

def test_treinta_codigos_por_hora_e_ip_y_no_diez():
    assert acc.MAX_CODES_PER_IP_HOUR == 30
    ip = "198.51.100.4"
    register()
    for index in range(29):
        seed_codes(f"email:alumna{index}@correo.com", 1, ip=ip)
    ok = client.post("/api/auth/request-code", json={"email": EMAIL}, headers={"X-Forwarded-For": ip})
    assert ok.status_code == 200, "con 29 en la hora, el aula sigue pidiendo códigos"
    blocked = client.post("/api/auth/request-code", json={"email": "otra@correo.com"},
                          headers={"X-Forwarded-For": ip})
    assert blocked.status_code == 429


def test_una_peticion_rechazada_por_limite_no_deja_fila_ni_codigo():
    ana = register().json()
    key = acc.contact_key_for(EMAIL)
    seed_codes(key, acc.MAX_CODES_PER_HOUR)
    assert client.post("/api/auth/request-code", json={"email": EMAIL}).status_code == 429
    with acc.get_engine().connect() as conn:
        count = conn.execute(text("SELECT COUNT(*) FROM login_codes WHERE contact_key = :ck"), {"ck": key}).scalar()
    assert count == acc.MAX_CODES_PER_HOUR
    assert ana["user_id"]


def test_dos_peticiones_simultaneas_no_se_saltan_el_limite(monkeypatch):
    """La fila se confirma antes de contar: la otra petición, que llega
    justo entre medias, ya se ve y el límite no se supera."""
    register()
    engine = acc.get_engine()
    key = acc.contact_key_for(EMAIL)
    seed_codes(key, acc.MAX_CODES_PER_HOUR - 1, minutes_ago=30)
    real_wait = acc._window_wait
    state = {"rival": False}

    def racing_wait(conn, own_id, channel, filters, limit, now):
        if not state["rival"]:
            state["rival"] = True
            # La otra petición ya ha confirmado su fila, un poco más tarde que esta.
            acc._insert_code_row(conn, "rival", key, "acc_x", "email", "hash", now + timedelta(milliseconds=5), None)
        return real_wait(conn, own_id, channel, filters, limit, now)

    monkeypatch.setattr(acc, "_window_wait", racing_wait)
    with pytest.raises(acc.RateLimitError):
        acc.create_login_code(engine, "acc_x", key, "email", "")
    with engine.connect() as conn:
        count = conn.execute(text("SELECT COUNT(*) FROM login_codes WHERE contact_key = :ck"), {"ck": key}).scalar()
    assert count == acc.MAX_CODES_PER_HOUR, "queda la fila rival y se retira la propia"


def test_un_codigo_recien_pedido_vale_y_la_fila_queda_activa():
    register()
    code = client.post("/api/auth/request-code", json={"email": EMAIL}).json()["dev_code"]
    with acc.get_engine().connect() as conn:
        used = conn.execute(text("SELECT used_at FROM login_codes WHERE channel = 'email'")).scalar()
    assert used is None
    assert client.post("/api/auth/verify-code", json={"email": EMAIL, "code": code}).status_code == 200


def test_tope_diario_de_codigos_fallados_por_contacto(fresh_db):
    register()
    key = acc.contact_key_for(EMAIL)
    # 29 fallos repartidos en códigos de las últimas horas: aún se puede entrar.
    seed_codes(key, 29, attempts=1, minutes_ago=120)
    with acc.get_engine().begin() as conn:
        conn.execute(text("UPDATE login_codes SET used_at = created_at WHERE contact_key = :ck"), {"ck": key})
    code = client.post("/api/auth/request-code", json={"email": EMAIL}).json()["dev_code"]
    wrong = "000000" if code != "000000" else "111111"
    assert client.post("/api/auth/verify-code", json={"email": EMAIL, "code": wrong}).status_code == 401
    # Con 30 fallos en 24 h ni el código bueno entra, aunque le queden intentos propios.
    resp = client.post("/api/auth/verify-code", json={"email": EMAIL, "code": code})
    assert resp.status_code == 401
    # Los intentos que acertaron no cuentan como fallos.
    with acc.get_engine().begin() as conn:
        conn.execute(text("UPDATE login_codes SET verified_at = created_at WHERE id LIKE 'sembrado-%'"))
    assert client.post("/api/auth/verify-code", json={"email": EMAIL, "code": code}).status_code == 200


def test_al_entrar_con_un_codigo_los_anteriores_dejan_de_valer(fresh_db):
    register()
    first = client.post("/api/auth/request-code", json={"email": EMAIL}).json()["dev_code"]
    with acc.get_engine().begin() as conn:
        conn.execute(text("UPDATE login_codes SET created_at = :c WHERE channel = 'email'"),
                     {"c": acc._iso(acc._now() - timedelta(minutes=2))})
    second = client.post("/api/auth/request-code", json={"email": EMAIL}).json()["dev_code"]
    assert client.post("/api/auth/verify-code", json={"email": EMAIL, "code": second}).status_code == 200
    with acc.get_engine().connect() as conn:
        unused = conn.execute(text(
            "SELECT COUNT(*) FROM login_codes WHERE channel = 'email' AND used_at IS NULL")).scalar()
    assert unused == 0
    if first != second:
        assert client.post("/api/auth/verify-code", json={"email": EMAIL, "code": first}).status_code == 401


def test_fallar_el_codigo_de_recuperacion_desde_otra_ip_no_bloquea_a_la_duena():
    ana = register().json()
    attacker, owner = "192.0.2.66", "192.0.2.10"
    for _ in range(acc.RECOVERY_MAX_ATTEMPTS_PER_HOUR):
        resp = client.post("/api/auth/recovery-login", headers={"X-Forwarded-For": attacker},
                           json={"email": EMAIL, "recovery_code": "EVR-AAAA-AAAA-AAAA"})
        assert resp.status_code == 401
    blocked = client.post("/api/auth/recovery-login", headers={"X-Forwarded-For": attacker},
                          json={"email": EMAIL, "recovery_code": ana["recovery_code"]})
    assert blocked.status_code == 429, "la IP que falla se bloquea a sí misma"
    mine = client.post("/api/auth/recovery-login", headers={"X-Forwarded-For": owner},
                       json={"email": EMAIL, "recovery_code": ana["recovery_code"]})
    assert mine.status_code == 200, mine.text


def test_el_limite_de_recuperacion_es_igual_con_cuenta_y_sin_ella():
    for _ in range(acc.RECOVERY_MAX_ATTEMPTS_PER_HOUR):
        resp = client.post("/api/auth/recovery-login",
                           json={"email": "nadie@correo.com", "recovery_code": "EVR-AAAA-AAAA-AAAA"})
        assert resp.status_code == 401
    resp = client.post("/api/auth/recovery-login",
                       json={"email": "nadie@correo.com", "recovery_code": "EVR-AAAA-AAAA-AAAA"})
    assert resp.status_code == 429
    with acc.get_engine().connect() as conn:
        keys = [r[0] for r in conn.execute(text("SELECT contact_key FROM login_codes")).fetchall()]
    assert keys and all("nadie" not in key for key in keys), "el correo no se guarda en claro"


def test_la_limpieza_de_codigos_antiguos_es_ocasional(monkeypatch):
    calls = []
    monkeypatch.setattr(acc, "purge_old_codes", lambda engine: calls.append(1))
    draws = iter([7, 0, 49])
    monkeypatch.setattr(acc.secrets, "randbelow", lambda n: next(draws))
    for _ in range(3):
        acc.maybe_purge_old_codes(acc.get_engine())
    assert calls == [1]
    assert "idx_login_codes_created" in {ix["name"] for ix in sa_inspect(acc.get_engine()).get_indexes("login_codes")}


# ---------------------------------------------------------------------------
# Validación de entradas
# ---------------------------------------------------------------------------

def test_el_correo_no_admite_signos_que_alteran_la_cabecera():
    for good in ("ana@correo.com", "josé@correo.com", "Ana.Perez+empleo@sub.correo-uno.es", "a_b%c@x1.org"):
        assert acc.is_valid_email(good), good
    for bad in ("ana@correo", "ana@@correo.com", "ana correo@x.com", "ana@correo.c",
                "ana@correo.com\r\nBcc: otra@correo.com", "ana@correo.com,otra@correo.com",
                "\"ana\"@correo.com", "ana@correo.com>", "<ana@correo.com>", "a" * 250 + "@x.com"):
        assert not acc.is_valid_email(bad), bad
    assert register("ana@correo.com\r\nBcc: otra@correo.com").status_code == 422
    assert register("ana;rm@correo.com").status_code == 422
    assert client.post("/api/auth/request-code", json={"email": "ana(x)@correo.com"}).status_code == 422


def test_json_que_no_se_puede_guardar_se_rechaza_con_400():
    ana = register().json()
    session = ana["user_id"]
    deep = "[" * 100 + "]" * 100
    abyss = "[" * 100_000 + "]" * 100_000
    bodies = [
        '{"progress": {"personal": {"sessionId": "%s", "email": "%s", "nota": NaN}}}' % (session, EMAIL),
        '{"progress": {"personal": {"sessionId": "%s", "email": "%s", "nota": Infinity}}}' % (session, EMAIL),
        '{"progress": {"personal": {"sessionId": "%s", "email": "%s", "nota": -Infinity}}}' % (session, EMAIL),
        '{"progress": {"personal": {"sessionId": "%s", "email": "%s", "nota": 1e999}}}' % (session, EMAIL),
        '{"progress": {"personal": {"sessionId": "%s", "email": "%s", "nota": "\\ud800"}}}' % (session, EMAIL),
        '{"progress": {"personal": {"sessionId": "%s", "email": "%s", "nota": %s}}}' % (session, EMAIL, deep),
        '{"progress": {"x": %s}}' % abyss,
    ]
    for raw in bodies:
        resp = client.put("/api/progress", content=raw.encode(),
                          headers={**bearer(ana["access_token"]), "Content-Type": "application/json"})
        assert resp.status_code == 400, (raw[:90], resp.status_code)
        assert isinstance(resp.json()["detail"], str)
    assert client.get("/api/progress", headers=bearer(ana["access_token"])).json()["version"] == 0
    # Un par sustituto completo (un emoji) sí es válido.
    ok = client.put("/api/progress", headers={**bearer(ana["access_token"]), "Content-Type": "application/json"},
                    content=('{"progress": {"personal": {"sessionId": "%s", "email": "%s", "nota": "\\ud83d\\ude00"}}}'
                             % (session, EMAIL)).encode())
    assert ok.status_code == 200, ok.text
    assert client.get("/api/progress", headers=bearer(ana["access_token"])).status_code == 200
    # Las demás rutas con cuerpo JSON aplican la misma regla.
    resp = client.post("/api/register/contact", content=b'{"firstName": NaN}',
                       headers={"Content-Type": "application/json"})
    assert resp.status_code == 400
    resp = client.post("/api/export-pdf", content=b'{"report": {"x": "\\udfff"}}',
                       headers={**bearer(ana["access_token"]), "Content-Type": "application/json"})
    assert resp.status_code == 400


def test_el_formulario_del_informe_rechaza_json_no_valido_con_422():
    ana = register().json()
    for raw in ('{"email": "%s", "peso": NaN}' % EMAIL, '{"email": "%s", "x": "\\ud800"}' % EMAIL,
                "{roto", "[" * 100_000):
        resp = analyze(ana["access_token"], raw_prefs=raw)
        assert resp.status_code == 422, (raw[:40], resp.status_code)
        assert isinstance(resp.json()["detail"], str)
    assert analyze(ana["access_token"]).status_code == 200


# ---------------------------------------------------------------------------
# Informe: fila de usuario, nivel y parámetros
# ---------------------------------------------------------------------------

def test_dos_informes_a_la_vez_no_chocan_por_la_fila_de_usuario(tmp_path):
    """Otro análisis crea la fila entre la consulta y el alta: se tolera y el informe se guarda."""
    engine = create_engine(f"sqlite:///{tmp_path / 'carrera.db'}")
    acc.reset_engine_for_tests(engine)
    rival = create_engine(f"sqlite:///{tmp_path / 'carrera.db'}")
    state = {"done": False}

    @event.listens_for(engine, "before_cursor_execute")
    def _rival_first(conn, cursor, statement, parameters, context, executemany):
        if statement.startswith("INSERT INTO users") and not state["done"]:
            state["done"] = True
            with rival.begin() as other:
                other.execute(text("INSERT INTO users (id, email) VALUES ('acc_carrera', 'x@guest.evalua.te')"))

    report_engine.store_report(engine, "acc_carrera", {"ok": True}, {"dataConsent": True}, 0)
    assert state["done"]
    with engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM users")).scalar() == 1
        assert conn.execute(text("SELECT COUNT(*) FROM employability_reports")).scalar() == 1
        assert conn.execute(text("SELECT COUNT(*) FROM user_consents")).scalar() == 1
    engine.dispose()
    rival.dispose()


def test_el_nivel_guardado_del_informe_tiene_tres_valores():
    engine = acc.get_engine()
    for score in (0, 49, 50, 79, 80, 100):
        report_engine.store_report(engine, "acc_nivel", {}, {}, score)
    with engine.connect() as conn:
        rows = conn.execute(text(
            "SELECT employability_score, level FROM employability_reports ORDER BY employability_score")).fetchall()
    assert [tuple(r) for r in rows] == [
        (0, "bajo"), (49, "bajo"), (50, "medio"), (79, "medio"), (80, "alto"), (100, "alto")]


def test_completed_games_ya_no_es_un_parametro_y_la_web_puede_seguir_enviandolo():
    assert "completed_games" not in inspect.signature(report_engine.build_report).parameters
    ana = register().json()
    resp = analyze(ana["access_token"], games={"completedGames": ["g1", "g2"], "answers": {}})
    assert resp.status_code == 200, resp.text


# ---------------------------------------------------------------------------
# Cuentas antiguas solo con WhatsApp
# ---------------------------------------------------------------------------

def test_una_cuenta_antigua_sin_correo_genera_informe_y_guarda_con_lo_que_envia_la_web():
    legacy = seed_legacy_whatsapp_account()
    prefs = {"email": "ana@correo.com", "fullName": "Ana Prueba"}
    assert analyze(legacy["access_token"], prefs=prefs).status_code == 200
    saved = client.put("/api/progress", headers=bearer(legacy["access_token"]),
                       json=personal(legacy["user_id"], email="ana@correo.com"))
    assert saved.status_code == 200, saved.text
    # Un teléfono distinto del de la cuenta sí la contradice.
    foreign = {"email": "ana@correo.com", "whatsapp": "+34 699 999 999", "fullName": "Ana Prueba"}
    assert analyze(legacy["access_token"], prefs=foreign).status_code == 422
    # Y sin ningún contacto no hay identidad que comprobar.
    assert analyze(legacy["access_token"], prefs={"fullName": "Ana Prueba"}).status_code == 422
    # El nombre sigue mandando.
    other_name = {"email": "ana@correo.com", "fullName": "Luis Otro"}
    assert analyze(legacy["access_token"], prefs=other_name).status_code == 422


def test_una_cuenta_con_correo_sigue_exigiendo_el_suyo():
    ana = register().json()
    assert analyze(ana["access_token"], prefs={"fullName": "Ana Prueba"}).status_code == 422
    assert analyze(ana["access_token"], prefs={"email": "luis@correo.com", "fullName": "Ana Prueba"}).status_code == 422
    assert analyze(ana["access_token"]).status_code == 200


# ---------------------------------------------------------------------------
# Lectura del CV: trabajo acotado
# ---------------------------------------------------------------------------

def make_cv(pages):
    buf = BytesIO()
    doc = canvas.Canvas(buf)
    for lines in pages:
        y = 800
        for line in lines:
            doc.drawString(50, y, line)
            y -= 16
        doc.showPage()
    doc.save()
    return buf.getvalue()


def test_una_pagina_con_demasiado_contenido_se_salta_y_el_resto_se_lee(monkeypatch):
    heavy = [f"Relleno número {n} " + "x" * 60 for n in range(45)]
    pdf = make_cv([["Ana Prueba", "EXPERIENCIA"], heavy, ["Página final"]])
    assert "Relleno número 3" in cv.extract_text(pdf)
    monkeypatch.setattr(cv, "MAX_PAGE_CONTENT_BYTES", 1500)
    text_read = cv.extract_text(pdf)
    assert "Ana Prueba" in text_read and "Página final" in text_read
    assert "Relleno" not in text_read


def test_la_lectura_del_cv_tiene_un_plazo_total(monkeypatch):
    pdf = make_cv([[f"Hoja {n}"] for n in range(6)])
    ticks = iter([0.0, 1.0, 2.0, 100.0, 101.0, 102.0, 103.0, 104.0])
    monkeypatch.setattr(cv.time, "monotonic", lambda: next(ticks))
    text_read = cv.extract_text(pdf)
    assert "Hoja 0" in text_read and "Hoja 1" in text_read, "lo ya leído se conserva"
    assert "Hoja 2" not in text_read


def test_una_pagina_que_no_se_puede_medir_no_se_lee():
    class Broken:
        def get_contents(self):
            raise ValueError("flujo roto")

    assert cv._page_is_too_heavy(Broken()) is True


def test_el_analisis_del_texto_no_se_dispara_con_entradas_hostiles():
    size = 200_000
    hostile = [
        "a" * size, "a." * (size // 2), "@" * size, "a@" * (size // 2), "a@a" * (size // 3),
        "\n" * size, " \n" * (size // 2), "1" + "(" * size, "1 " * (size // 2), "- " * (size // 2),
        ("a" * 60 + " ") * (size // 61), "a" * size + "@correo",
    ]
    start = time.perf_counter()
    for text_in in hostile:
        found = cv.has_email(text_in)
        cv._key_info_score(text_in, {}, found)
        cv._format_score(text_in, {})
        cv.find_linkedin(text_in)
    elapsed = time.perf_counter() - start
    assert elapsed < 1.0, f"{elapsed:.2f} s"
    assert cv.has_email("Contacto ana.perez@correo.com, Madrid")
    assert cv.has_email("x" * 5000 + "\nana@correo.com\n" + "y" * 5000)
    assert not cv.has_email("arroba suelta @ sin dominio") and not cv.has_email("")


# ---------------------------------------------------------------------------
# Esquema y motor
# ---------------------------------------------------------------------------

def test_un_paso_del_esquema_solo_tolera_que_ya_estuviera_aplicado():
    engine = acc.get_engine()
    acc._apply(engine, "ALTER TABLE accounts ADD COLUMN session_version INTEGER")  # ya existe
    acc._apply(engine, "CREATE INDEX idx_login_codes_ip ON login_codes (ip, created_at)")  # ya existe
    acc._apply(engine, f"INSERT INTO evaluate_schema (version) VALUES ({acc.SCHEMA_VERSION})")  # ya anotada
    with pytest.raises(Exception):
        acc._apply(engine, "ALTER TABLE tabla_que_no_existe ADD COLUMN x INTEGER")
    with pytest.raises(Exception):
        acc._apply(engine, "CREATE INDEX idx_roto ON login_codes (columna_que_no_existe)")


def test_la_version_del_esquema_no_se_anota_si_falla_un_paso(monkeypatch):
    engine = memory_engine()
    monkeypatch.setitem(acc._INDEXES, "idx_roto", ("login_codes", "columna_que_no_existe"))
    acc._ensure_tables(engine)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM evaluate_schema")).scalar() == 0
        conn.execute(text("SELECT version FROM account_progress WHERE 1 = 0"))  # el resto sí se aplicó
    # Resuelto el fallo, el siguiente arranque termina y la anota.
    monkeypatch.delitem(acc._INDEXES, "idx_roto")
    acc._ensure_tables(engine)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT version FROM evaluate_schema")).scalar() == acc.SCHEMA_VERSION


def test_un_fallo_en_tablas_o_columnas_deja_la_api_sin_base_y_se_reintenta(monkeypatch, tmp_path):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'esquema.db'}")
    monkeypatch.delenv("BACKEND_DATABASE_URL", raising=False)
    monkeypatch.setattr(acc, "_engine", None)
    monkeypatch.setattr(acc, "_engine_ready", False)
    monkeypatch.setitem(acc._ADDED_COLUMNS, "tabla_que_no_existe", {"x": "INTEGER"})
    assert acc.get_engine() is None
    monkeypatch.delitem(acc._ADDED_COLUMNS, "tabla_que_no_existe")
    assert acc.get_engine() is not None


def test_una_base_anterior_recibe_la_columna_de_version_sin_perder_datos():
    engine = memory_engine()
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE account_progress (account_id VARCHAR(64) PRIMARY KEY, progress_json TEXT, "
                          "cv_json TEXT, report_json TEXT, updated_at VARCHAR(40))"))
        conn.execute(text("INSERT INTO account_progress (account_id, progress_json, updated_at) "
                          "VALUES ('acc_vieja', '{\"paso\": 1}', '2026-12-01T00:00:00+00:00')"))
        conn.execute(text("CREATE TABLE evaluate_schema (version INTEGER PRIMARY KEY)"))
        conn.execute(text("INSERT INTO evaluate_schema (version) VALUES (2)"))
    acc._ensure_tables(engine)
    acc._ensure_tables(engine)  # repetirla no cambia nada
    stored = acc.get_progress(engine, "acc_vieja")
    assert stored["progress"] == {"paso": 1} and stored["version"] == 0
    assert acc.save_progress(engine, "acc_vieja", progress={"paso": 2}, base_version=0)["version"] == 1


def test_no_se_duplica_el_indice_de_consentimientos_que_ya_existe_en_produccion():
    engine = memory_engine()
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE user_consents (id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(64) NOT NULL, "
                          "data_consent INTEGER NOT NULL DEFAULT 0, gdpr_consent INTEGER NOT NULL DEFAULT 0, "
                          "consent_version VARCHAR(64), consent_ts VARCHAR(40), created_at TIMESTAMP)"))
        conn.execute(text("CREATE INDEX idx_user_id ON user_consents (user_id)"))
    acc._ensure_tables(engine)
    names = {ix["name"] for ix in sa_inspect(engine).get_indexes("user_consents")}
    assert names == {"idx_user_id"}
    # En una base nueva sí se crea el propio.
    fresh = {ix["name"] for ix in sa_inspect(acc.get_engine()).get_indexes("user_consents")}
    assert fresh == {"idx_consents_user"}


def test_con_mysql_el_motor_guarda_una_conexion_y_la_comprueba(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "mysql+pymysql://u:p@127.0.0.1:9/db")
    monkeypatch.delenv("BACKEND_DATABASE_URL", raising=False)
    monkeypatch.setattr(acc, "_engine", None)
    monkeypatch.setattr(acc, "_engine_ready", False)
    monkeypatch.setattr(acc, "_ensure_tables", lambda engine: None)
    engine = acc.get_engine()
    pool = engine.pool
    assert type(pool).__name__ == "QueuePool"
    assert pool.size() == 1 and pool._max_overflow == 2
    assert pool._pre_ping is True and pool._recycle == 300
    assert engine.hide_parameters is True
    engine.dispose()


# ---------------------------------------------------------------------------
# Rutas, errores y dependencias
# ---------------------------------------------------------------------------

def test_las_rutas_con_trabajo_que_bloquea_no_son_corrutinas():
    blocking = {
        "/api/register/contact", "/api/informe-ia/feedback", "/api/analyze", "/api/export-pdf",
        "/api/auth/request-code", "/api/auth/verify-code", "/api/auth/recovery-code",
        "/api/auth/recovery-login", "/api/auth/logout", "/api/auth/me", "/api/progress", "/api/account/data",
    }
    seen = set()
    pending = list(app.routes)
    while pending:
        route = pending.pop()
        # Según la versión de FastAPI, las rutas de un router incluido van anidadas.
        nested = getattr(route, "original_router", None) or route
        pending.extend(r for r in getattr(nested, "routes", []) if r is not route)
        if getattr(route, "path", None) in blocking:
            seen.add(route.path)
            assert not inspect.iscoroutinefunction(route.endpoint), route.path
    assert seen == blocking


def test_un_error_imprevisto_responde_500_sin_relanzar_ni_registrar_el_mensaje(monkeypatch, caplog):
    ana = register().json()

    def boom(*args, **kwargs):
        raise RuntimeError("secreto@correo.com y más datos personales")

    monkeypatch.setattr(acc, "get_progress", boom)
    with caplog.at_level(logging.DEBUG):
        # El cliente de pruebas relanzaría la excepción si saliera de la aplicación.
        resp = client.get("/api/progress", headers=bearer(ana["access_token"]))
    assert resp.status_code == 500 and resp.json() == {"detail": INTERNAL}
    assert resp.headers.get("cache-control") == "no-store"
    assert "secreto" not in caplog.text and "Traceback" not in caplog.text
    assert "RuntimeError" in caplog.text and "/api/progress" in caplog.text
    assert all(record.exc_info is None for record in caplog.records)


def test_todas_las_dependencias_de_la_api_tienen_tope_superior():
    with open(os.path.join(ROOT, "api", "requirements.txt"), encoding="utf-8") as handle:
        lines = [line.strip() for line in handle if line.strip() and not line.startswith("#")]
    assert len(lines) >= 10
    for line in lines:
        assert re.fullmatch(r"[A-Za-z0-9_-]+>=[0-9.]+,<[0-9.]+", line), line
    with open(os.path.join(ROOT, "requirements.txt"), encoding="utf-8") as handle:
        root = handle.read()
    assert "-r api/requirements.txt" in root


def test_varios_guardados_a_la_vez_con_la_misma_version_de_partida(tmp_path):
    """Con hilos de verdad y una base en disco: de ocho escrituras que parten de la versión 1 entra una."""
    from concurrent.futures import ThreadPoolExecutor

    engine = create_engine(f"sqlite:///{tmp_path / 'hilos.db'}", connect_args={"timeout": 30})
    acc.reset_engine_for_tests(engine)
    acc.save_progress(engine, "acc_hilos", progress={"paso": 0})

    def write(number):
        try:
            return acc.save_progress(engine, "acc_hilos", progress={"paso": number}, base_version=1)["version"]
        except acc.ProgressConflict as conflict:
            return -conflict.version

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(write, range(1, 9)))
    assert sorted(results) == [-2] * 7 + [2]
    assert acc.get_progress(engine, "acc_hilos")["version"] == 2
    engine.dispose()
