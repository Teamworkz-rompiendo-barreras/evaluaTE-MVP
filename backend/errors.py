# backend/errors.py
"""Errores de la API con una forma única.

Toda respuesta de error lleva `detail` como frase en castellano. Los
errores de formulario añaden `errors`, con un mensaje por campo.
"""
import logging
from typing import Any, Dict, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger(__name__)

UNAVAILABLE = "El servicio no está disponible en este momento. Inténtalo de nuevo en unos minutos."
INVALID_SESSION = "Tu sesión ya no es válida. Accede de nuevo con tu código."
INVALID_BODY = "Los datos enviados no son válidos. Revisa el formulario e inténtalo de nuevo."
INTERNAL = "No hemos podido completar la operación. Inténtalo de nuevo en unos minutos."
DATA_DELETED_SESSION = "Esta sesión ya no puede guardar datos tras el borrado. Accede de nuevo con tu código."

_STATUS_MESSAGES = {
    401: INVALID_SESSION,
    403: "No tienes permiso para hacer esto.",
    404: "No hemos encontrado lo que buscas.",
    405: "Esta operación no está permitida.",
    413: "Los datos enviados son demasiado grandes.",
    422: INVALID_BODY,
}


class ApiError(HTTPException):
    """Error con mensaje legible y, si procede, mensajes por campo.

    `extra` añade claves propias a la respuesta (por ejemplo la versión
    guardada en un conflicto de escritura).
    """

    def __init__(self, status_code: int, message: str,
                 errors: Optional[Dict[str, str]] = None,
                 headers: Optional[Dict[str, str]] = None,
                 extra: Optional[Dict[str, Any]] = None):
        super().__init__(status_code=status_code, detail=message, headers=headers)
        self.errors = errors or None
        self.extra = extra or None


def field_errors(status_code: int, errors: Dict[str, str],
                 retry_after: Optional[int] = None) -> ApiError:
    """Error de formulario: `detail` resume y `errors` detalla por campo."""
    message = errors.get("contact") or next(iter(errors.values()), INVALID_BODY)
    headers = {"Retry-After": str(retry_after)} if retry_after else None
    return ApiError(status_code, message, errors=errors, headers=headers)


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, exc: StarletteHTTPException):
        detail = exc.detail
        if not isinstance(detail, str) or not detail.strip():
            detail = _STATUS_MESSAGES.get(exc.status_code, INTERNAL)
        elif not isinstance(exc, ApiError) and exc.status_code in _STATUS_MESSAGES and detail.isascii():
            # Mensajes por defecto del framework («Not Found»…), en inglés.
            detail = _STATUS_MESSAGES[exc.status_code]
        content = {**(getattr(exc, "extra", None) or {}), "detail": detail}
        errors = getattr(exc, "errors", None)
        if errors:
            content["errors"] = errors
        return JSONResponse(content, status_code=exc.status_code, headers=getattr(exc, "headers", None))

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError):
        return JSONResponse({"detail": INVALID_BODY}, status_code=422)

    @app.middleware("http")
    async def _unexpected_error(request: Request, call_next):
        # Los fallos imprevistos se paran aquí y no en un manejador de
        # `Exception`: Starlette vuelve a lanzar la excepción después de
        # ese manejador y el servidor escribe la traza completa, que
        # puede llevar datos personales. Al registro va solo el tipo.
        try:
            return await call_next(request)
        except Exception as exc:
            logger.error("Error no controlado en %s: %s", request.url.path, type(exc).__name__)
            return JSONResponse({"detail": INTERNAL}, status_code=500)
