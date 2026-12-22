"""Servidor para las pruebas en navegador.

Sirve la API real (SQLite de desarrollo) y la web compilada con las
mismas cabeceras que vercel.json, para que la política de seguridad de
contenido (CSP) se pruebe igual que en producción.

    APP_ENV=development SECRET_KEY=... python -m uvicorn e2e.server:app --port 18080
"""
import json
import mimetypes
import re
from pathlib import Path

from fastapi import Request
from fastapi.responses import FileResponse, Response

from backend.main import app

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "nuevo-frontend" / "dist"
_RULES = [
    (re.compile(rule["source"]), {h["key"]: h["value"] for h in rule["headers"]})
    for rule in json.loads((ROOT / "vercel.json").read_text(encoding="utf-8")).get("headers", [])
]


def _headers_for(path: str) -> dict:
    headers: dict = {}
    for pattern, values in _RULES:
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
    # Aplicación de una sola página: cualquier otra ruta sirve index.html.
    return FileResponse(DIST / "index.html", media_type="text/html")
