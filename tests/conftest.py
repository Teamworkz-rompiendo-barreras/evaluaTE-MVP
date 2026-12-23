"""Entorno común de las pruebas: clave de firma, modo desarrollo y ruta del proyecto."""
import os
import sys

os.environ.setdefault("SECRET_KEY", "clave-solo-para-tests-de-32-caracteres-min")
os.environ.setdefault("APP_ENV", "development")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
