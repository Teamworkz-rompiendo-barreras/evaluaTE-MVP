"""Registro solo con correo: validación y límites de los campos."""
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool

from sqlalchemy import text
from backend import accounts as acc
from backend.main import app, validate_contact_channel

client = TestClient(app)


def _fresh_db():
    acc.reset_engine_for_tests(create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool))


def _register(**changes):
    body = {"firstName": "Ana", "lastName": "Prueba", "email": "ana@correo.com", "dataConsent": True}
    body.update(changes)
    return client.post("/api/register/contact", json=body)


def test_sin_correo_devuelve_errores_por_campo():
    errors = validate_contact_channel("")
    assert "correo electrónico" in errors["email"]
    assert "contact" in errors


def test_el_mensaje_del_correo_solo_habla_del_codigo():
    # Por correo solo se envía el código de acceso, nunca el informe.
    assert "informe" not in validate_contact_channel("")["email"]


def test_solo_email_valido():
    assert validate_contact_channel("nombre@correo.com") == {}


def test_email_invalido():
    errors = validate_contact_channel("abc")
    assert "correo válido" in errors["email"]


def test_whatsapp_enviado_se_ignora_si_hay_correo():
    # Minimización: el número no se pide ni se guarda en cuentas nuevas.
    _fresh_db()
    resp = _register(whatsapp="+34600000000")
    assert resp.status_code == 200
    with acc.get_engine().connect() as conn:
        assert conn.execute(text("SELECT phone FROM accounts")).scalar() is None


def test_errores_por_campo_con_detail_legible():
    _fresh_db()
    resp = _register(firstName="", email="abc", dataConsent=False)
    assert resp.status_code == 422
    body = resp.json()
    assert isinstance(body["detail"], str) and body["detail"]
    assert set(body["errors"]) == {"firstName", "email", "dataConsent"}


def test_nombre_y_correo_demasiado_largos_dan_422():
    _fresh_db()
    resp = _register(firstName="A" * 121, lastName="B" * 121, email="a" * 250 + "@correo.com")
    assert resp.status_code == 422
    errors = resp.json()["errors"]
    assert "120" in errors["firstName"] and "120" in errors["lastName"]
    assert "email" in errors
    # En el límite sí se acepta.
    assert _register(firstName="A" * 120).status_code == 200


def test_cuerpos_que_no_son_un_objeto_dan_400_y_no_500():
    _fresh_db()
    for raw in (b"[]", b'"hola"', b"null", b"123", b"{mal"):
        resp = client.post("/api/register/contact", content=raw,
                           headers={"Content-Type": "application/json"})
        assert resp.status_code == 400, raw
        assert isinstance(resp.json()["detail"], str)


def test_sin_base_de_datos_el_registro_da_503_y_nunca_sesion_de_invitado(monkeypatch):
    _fresh_db()

    def boom(*args, **kwargs):
        raise RuntimeError("base caída")

    monkeypatch.setattr(acc, "create_or_link_account", boom)
    resp = _register()
    assert resp.status_code == 503
    assert "access_token" not in resp.text and "usr_" not in resp.text

    monkeypatch.setattr(acc, "get_engine", lambda: None)
    assert _register().status_code == 503


def test_dos_registros_a_la_vez_con_el_mismo_correo_no_fallan(monkeypatch):
    """Si otra petición crea la cuenta entre la búsqueda y el alta, se
    devuelve la cuenta existente en vez de un error 500."""
    _fresh_db()
    engine = acc.get_engine()
    real_find = acc.find_account_by_email
    calls = {"n": 0}

    def racing_find(eng, email):
        calls["n"] += 1
        if calls["n"] == 1:
            # La otra petición gana justo después de esta búsqueda.
            acc.find_account_by_email = real_find
            acc.create_or_link_account(eng, "Ana", "Otra", email)
            return None
        return real_find(eng, email)

    monkeypatch.setattr(acc, "find_account_by_email", racing_find)
    account, existing = acc.create_or_link_account(engine, "Ana", "Prueba", "ana@correo.com")
    assert existing is True and account["email"] == "ana@correo.com"
