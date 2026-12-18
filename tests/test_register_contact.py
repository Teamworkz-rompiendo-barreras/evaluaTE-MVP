"""EV-02: regla de canal de contacto (correo o WhatsApp) sin fallo silencioso."""
import os
import sys

os.environ.setdefault("SECRET_KEY", "test-secret-key-for-local-tests-only")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

from backend.main import validate_contact_channel


def test_sin_canal_devuelve_errores_por_campo():
    errors = validate_contact_channel("", "")
    assert errors["contact"] == "Deja al menos un medio de contacto: correo o WhatsApp."
    assert "email" in errors and "whatsapp" in errors


def test_solo_email_valido():
    assert validate_contact_channel("nombre@correo.com", "") == {}


def test_solo_whatsapp_valido():
    assert validate_contact_channel("", "+34 600 000 000") == {}


def test_email_invalido():
    errors = validate_contact_channel("abc", "")
    assert "correo válido" in errors["email"]


def test_whatsapp_sin_prefijo_internacional():
    errors = validate_contact_channel("", "600000000")
    assert "formato internacional" in errors["whatsapp"]


def test_ambos_validos():
    assert validate_contact_channel("nombre@correo.com", "+34600000000") == {}
