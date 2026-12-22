"""Registro solo con correo (sin WhatsApp, auditoría 2026-12-22)."""
import os
import sys

os.environ.setdefault("SECRET_KEY", "test-secret-key-for-local-tests-only")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

from backend.main import validate_contact_channel


def test_sin_correo_devuelve_errores_por_campo():
    errors = validate_contact_channel("", "")
    assert "correo electrónico" in errors["email"]
    assert "contact" in errors


def test_solo_email_valido():
    assert validate_contact_channel("nombre@correo.com", "") == {}


def test_solo_whatsapp_ya_no_vale_para_registrarse():
    errors = validate_contact_channel("", "+34 600 000 000")
    assert "correo electrónico" in errors["email"]


def test_email_invalido():
    errors = validate_contact_channel("abc", "")
    assert "correo válido" in errors["email"]


def test_whatsapp_enviado_se_ignora_si_hay_correo():
    # Minimización: el número no se pide ni se guarda en cuentas nuevas.
    assert validate_contact_channel("nombre@correo.com", "+34600000000") == {}
