"""Servidor para las pruebas en navegador.

Sirve la API real (SQLite de desarrollo) y la web compilada con las
mismas cabeceras y reescrituras que vercel.json, para que la política
de seguridad de contenido (CSP), la caché y los 404 se prueben igual
que en producción.

    APP_ENV=development SECRET_KEY=... python -m uvicorn e2e.server:app --port 18080
"""
import json
import mimetypes
import re
import tempfile
from pathlib import Path

from fastapi import Request
from fastapi.responses import FileResponse, Response

# Cada arranque usa una base SQLite nueva: los límites por hora (códigos
# por correo y por IP) no se arrastran de una pasada a la siguiente.
tempfile.tempdir = tempfile.mkdtemp(prefix="evaluate-e2e-")

from backend.main import app  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "nuevo-frontend" / "dist"
_VERCEL = json.loads((ROOT / "vercel.json").read_text(encoding="utf-8"))
_HEADER_RULES = [
    (re.compile(rule["source"]), {h["key"]: h["value"] for h in rule["headers"]})
    for rule in _VERCEL.get("headers", [])
]
# Reescrituras que llevan a la aplicación de una sola página. Las de la
# API no hacen falta aquí: la API ya está montada en esta aplicación.
_SPA_REWRITES = [
    re.compile(rule["source"])
    for rule in _VERCEL.get("rewrites", [])
    if rule.get("destination") == "/index.html"
]

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("font/woff2", ".woff2")


def _headers_for(path: str) -> dict:
    headers: dict = {}
    for pattern, values in _HEADER_RULES:
        if pattern.fullmatch(path):
            headers.update(values)
    return headers


@app.middleware("http")
async def vercel_headers(request: Request, call_next):
    response = await call_next(request)
    for key, value in _headers_for(request.url.path).items():
        response.headers.setdefault(key, value)
    return response


@app.get("/{full_path:path}", include_in_schema=False)
async def static_files(full_path: str):
    if full_path.startswith("api/"):
        return Response(status_code=404)
    candidate = (DIST / full_path).resolve()
    if full_path and candidate.is_file() and DIST in candidate.parents:
        media_type = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
        return FileResponse(candidate, media_type=media_type)
    # Como en Vercel: solo las rutas de la aplicación reciben index.html.
    # Un fichero que no existe (/assets/x.js, /favicon.ico) es un 404.
    path = "/" + full_path
    if any(pattern.fullmatch(path) for pattern in _SPA_REWRITES):
        return FileResponse(DIST / "index.html", media_type="text/html")
    return Response("No encontrado", status_code=404, media_type="text/plain; charset=utf-8")
