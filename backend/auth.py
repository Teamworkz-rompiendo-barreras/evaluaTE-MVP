# backend/auth.py
"""
Capa de Seguridad e Identidad.
Emisión y validación de tokens JWT mediante infraestructura Timezone-Aware.
"""
import os
import jwt
import logging
from datetime import datetime, timedelta, timezone
from fastapi import HTTPException, status, Depends
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

try:
    from backend.env_loader import load_backend_env
except ImportError:
    from env_loader import load_backend_env

load_backend_env()
logger = logging.getLogger(__name__)

security = HTTPBearer()

# RESOLUCIÓN CRÍTICA: Eliminación del secreto en código (Patrón Fail-Fast)
SECRET_KEY = os.getenv("SECRET_KEY")
if not SECRET_KEY:
    logger.critical("FATAL: SECRET_KEY no está definida en las variables de entorno.")
    raise ValueError("FATAL: El servidor no puede arrancar. Falta la SECRET_KEY de producción.")

ALGORITHM = "HS256"

def create_access_token(data: dict, expires_delta: timedelta = None) -> str:
    """Genera un JWT firmado (Timezone-aware).

    Por defecto 2 horas (sesiones temporales). Las sesiones de cuenta
    de candidaturas (EV-15) usan 7 días: la evaluación puede durar
    varios días y el acceso se recupera con código, sin contraseña.
    """
    to_encode = data.copy()

    # RESOLUCIÓN CRÍTICA: Uso de timezone.utc para evitar discrepancias de reloj en servidores Linux
    expire = datetime.now(timezone.utc) + (expires_delta or timedelta(hours=2))

    # EV-33: cada token es único (iat + jti). Sin esto, dos
    # tokens de la misma cuenta emitidos en el mismo segundo
    # eran idénticos, y la tumba de borrado (EV-32) o la
    # invalidación en el frontend podían bloquear un acceso
    # nuevo legítimo que coincidiera en el segundo.
    import uuid as _uuid

    to_encode.update({
        "exp": expire,
        "iat": datetime.now(timezone.utc),
        "jti": _uuid.uuid4().hex,
    })
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

def _session_still_valid(payload: dict) -> bool:
    """Sesiones de cuenta: comprueba el corte de sesiones.

    El JWT no guarda estado, así que una sesión emitida en el
    registro (sin probar el correo) seguiría valiendo 7 días aunque
    el dueño del correo ya hubiera entrado. Cada cuenta guarda una
    versión de sesión y el token lleva la suya ("sv"): si no
    coinciden, la sesión ya no sirve. Sin base de datos
    no hay cuentas que proteger y la sesión se acepta.
    """
    sub = payload.get("sub") or ""
    if not str(sub).startswith("acc_"):
        return True
    try:
        from backend import accounts as acc
    except ImportError:
        import accounts as acc
    engine = acc.get_engine()
    if engine is None:
        return True
    return acc.session_is_current(engine, sub, payload.get("sv"))


def decode_token_sub(token: str):
    """Sub de un JWT válido y vigente, o None. Para endpoints opcionales (EV-23)."""
    if not token:
        return None
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except jwt.InvalidTokenError:
        return None
    if not _session_still_valid(payload):
        return None
    return payload.get("sub") or None


async def get_current_user(credentials: HTTPAuthorizationCredentials = Depends(security)) -> str:
    """Valida el JWT, verifica expiración matemática y extrae el ID del usuario de forma segura."""
    token = credentials.credentials
    try:
        # La librería PyJWT verifica automáticamente la clave 'exp' contra la hora UTC actual
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id: str = payload.get("sub")
        
        if not user_id:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Token inválido: Ausencia de identificador de usuario.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        if not _session_still_valid(payload):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Sesión no válida. Accede con tu código.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        return user_id
        
    except HTTPException:
        raise
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sesión expirada. Por favor, inicia sesión de nuevo.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    except jwt.InvalidTokenError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Credenciales inválidas o manipuladas.",
            headers={"WWW-Authenticate": "Bearer"},
        )