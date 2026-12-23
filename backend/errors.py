# backend/errors.py
"""Errores de la API con una forma única.

Toda respuesta de error lleva `detail` como frase en castellano. Los
errores de formulario añaden `errors`, con un mensaje por campo.
"""
import logging
from typing import Dict, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger(__name__)

UNAVAILABLE = "El servicio no está disponible en este momento. Inténtalo de nuevo en unos minutos."
INVALID_SESSION = "Tu sesión ya no es válida. Accede de nuevo con tu código."
INVALID_BODY = "Los datos enviados no son válidos. Revisa el formulario e inténtalo de nuevo."
INTERNAL = "No hemos podido completar la operación. Inténtalo de nuevo en unos minutos."

_STATUS_MESSAGES = {
    401: INVALID_SESSION,
    403: "No tienes permiso para hacer esto.",
    404: "No hemos encontrado lo que buscas.",
    405: "Esta operación no está permitida.",
    413: "Los datos enviados son demasiado grandes.",
    422: INVALID_BODY,
}


class ApiError(HTTPException):
    """Error con mensaje legible y, si procede, mensajes por campo."""

    def __init__(self, status_code: int, message: str,
                 errors: Optional[Dict[str, str]] = None,
                 headers: Optional[Dict[str, str]] = None):
        super().__init__(status_code=status_code, detail=message, headers=headers)
        self.errors = errors or None


def field_errors(status_code: int, errors: Dict[str, str]) -> ApiError:
    """Error de formulario: `detail` resume y `errors` detalla por campo."""
    message = errors.get("contact") or next(iter(errors.values()), INVALID_BODY)
    return ApiError(status_code, message, errors=errors)


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, exc: StarletteHTTPException):
        detail = exc.detail
        if not isinstance(detail, str) or not detail.strip():
            detail = _STATUS_MESSAGES.get(exc.status_code, INTERNAL)
        elif not isinstance(exc, ApiError) and exc.status_code in _STATUS_MESSAGES and detail.isascii():
            # Mensajes por defecto del framework («Not Found»…), en inglés.
            detail = _STATUS_MESSAGES[exc.status_code]
        content = {"detail": detail}
        errors = getattr(exc, "errors", None)
        if errors:
            content["errors"] = errors
        return JSONResponse(content, status_code=exc.status_code, headers=getattr(exc, "headers", None))

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError):
        return JSONResponse({"detail": INVALID_BODY}, status_code=422)

    @app.exception_handler(Exception)
    async def _unexpected_error(request: Request, exc: Exception):
        # Solo el tipo: el mensaje de una excepción puede llevar datos personales.
        logger.error("Error no controlado en %s: %s", request.url.path, type(exc).__name__)
        return JSONResponse({"detail": INTERNAL}, status_code=500)
