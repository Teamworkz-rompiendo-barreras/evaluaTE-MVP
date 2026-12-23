# backend/auth.py
"""Sesiones: emisión y validación de los tokens JWT de cuenta."""
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Tuple

import jwt
from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

try:
    from backend.env_loader import load_backend_env
    from backend import accounts as acc
    from backend.errors import ApiError, DATA_DELETED_SESSION, INVALID_SESSION, UNAVAILABLE, field_errors
except ImportError:
    from env_loader import load_backend_env
    import accounts as acc
    from errors import ApiError, DATA_DELETED_SESSION, INVALID_SESSION, UNAVAILABLE, field_errors

load_backend_env()
logger = logging.getLogger(__name__)

security = HTTPBearer(auto_error=False)

# Sin clave no se arranca: nunca hay un secreto por defecto en el código.
SECRET_KEY = os.getenv("SECRET_KEY")
if not SECRET_KEY:
    raise ValueError("Falta SECRET_KEY en las variables de entorno.")
if len(SECRET_KEY) < 32:
    logger.warning("SECRET_KEY tiene menos de 32 caracteres: usa una más larga y aleatoria.")

ALGORITHM = "HS256"
_BEARER = {"WWW-Authenticate": "Bearer"}


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None) -> str:
    """Genera un JWT firmado. Cada token es único (iat + jti)."""
    now = datetime.now(timezone.utc)
    to_encode = {
        **data,
        "exp": now + (expires_delta or timedelta(hours=2)),
        "iat": now,
        "jti": uuid.uuid4().hex,
    }
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def account_token(account: Dict[str, Any]) -> str:
    """Sesión de cuenta: 7 días y con la versión de sesión vigente."""
    return create_access_token(
        data={"sub": account["id"], "type": "account", "sv": acc.session_version(account)},
        expires_delta=timedelta(days=acc.ACCOUNT_TOKEN_DAYS),
    )


def _read_token(token: str) -> Tuple[Optional[Dict[str, Any]], bool, Dict[str, Any]]:
    """(cuenta, sesión vigente, contenido) de un token bien firmado y sin caducar.

    El JWT no guarda estado: la cuenta lleva una versión de sesión y el
    token la suya («sv»). Si no coinciden, la sesión se cerró después
    de emitirse. Lanza 503 si no hay base de datos.
    """
    payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    sub = str(payload.get("sub") or "")
    if not sub.startswith("acc_"):
        return None, False, payload
    engine = acc.get_engine()
    if engine is None:
        raise ApiError(503, UNAVAILABLE)
    account = acc.find_account_by_id(engine, sub)
    current = bool(account) and acc.token_version_is_current(account, payload.get("sv"))
    return account, current, payload


def decode_token_sub(token: str) -> Optional[str]:
    """Identificador de cuenta de un token válido y vigente, o None."""
    if not token:
        return None
    try:
        account, current, _ = _read_token(token)
    except jwt.InvalidTokenError:
        return None
    return account["id"] if account and current else None


def _session_account(credentials: Optional[HTTPAuthorizationCredentials], for_writing: bool) -> Dict[str, Any]:
    if credentials is None or not credentials.credentials:
        raise ApiError(401, INVALID_SESSION, headers=_BEARER)
    try:
        account, current, payload = _read_token(credentials.credentials)
    except jwt.ExpiredSignatureError:
        raise ApiError(401, "Tu sesión ha caducado. Accede de nuevo con tu código.", headers=_BEARER)
    except jwt.InvalidTokenError:
        raise ApiError(401, INVALID_SESSION, headers=_BEARER)
    if account and current:
        return account
    if for_writing and account and acc.predates_data_deletion(account, payload.get("iat")):
        raise field_errors(409, {"progress": DATA_DELETED_SESSION})
    raise ApiError(401, INVALID_SESSION, headers=_BEARER)


# Dependencias sin `async`: consultan la base de datos, así que FastAPI
# las ejecuta en su grupo de hilos y no bloquean el bucle de eventos.
def get_current_account(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
) -> Dict[str, Any]:
    """Cuenta de la sesión. Se lee una vez y la reutiliza toda la petición."""
    return _session_account(credentials, for_writing=False)


def get_account_for_writing(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
) -> Dict[str, Any]:
    """Cuenta de la sesión en las rutas que guardan datos de la evaluación.

    Una sesión anterior al borrado de los datos recibe 409 en vez de
    401: la web distingue así un guardado tardío (otra pestaña, envío
    retrasado), que no debe recrear lo borrado, de una sesión caducada.
    """
    return _session_account(credentials, for_writing=True)
