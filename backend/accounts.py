# backend/accounts.py
"""
EV-15: cuentas de candidaturas y códigos de acceso sin contraseña.

Persistencia con SQL crudo portable (Postgres/MySQL/SQLite) sobre
DATABASE_URL. Sin DATABASE_URL:
- APP_ENV=development: SQLite en archivo temporal (solo pruebas locales).
- Producción: los endpoints de auth devuelven 503 honesto.

Los códigos de 6 dígitos nunca se guardan en claro: se almacena
HMAC-SHA256(SECRET_KEY, contact_key + ":" + código).
"""
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from sqlalchemy import create_engine, text

try:
    from backend.env_loader import load_backend_env
except ImportError:
    from env_loader import load_backend_env

load_backend_env()
logger = logging.getLogger(__name__)

SECRET_KEY = os.getenv("SECRET_KEY", "")

CODE_TTL_MINUTES = 10
CODE_MAX_ATTEMPTS = 5
RESEND_WAIT_SECONDS = 60
MAX_CODES_PER_HOUR = 5
MAX_CODES_PER_IP_HOUR = 10
ACCOUNT_TOKEN_DAYS = 7

_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$")
_E164_RE = re.compile(r"^\+[1-9]\d{7,14}$")

_engine = None
_engine_ready = False


def app_env() -> str:
    return (os.getenv("APP_ENV") or "production").strip().lower()


def is_development() -> bool:
    return app_env() == "development"


def get_engine():
    """Motor SQLAlchemy perezoso. None si no hay base de datos usable.

    EV-38 (E2E 2026-12-22, segunda cuenta sin verificar nunca): un
    fallo transitorio al inicializar (arranque en frío serverless
    contra TiDB: límite de conexiones, timeout) dejaba
    _engine_ready=True con _engine=None: la instancia caliente
    respondía 503 para siempre y todos los reintentos —incluida la
    recarga— caían en la misma instancia envenenada. La primera
    cuenta entraba en una instancia sana; la ráfaga de la segunda
    (me + progress concurrentes) podía crear la instancia que
    fallaba al nacer. Ahora un fallo de inicialización no se
    cachea: la siguiente petición reintenta, y el pool no retiene
    conexiones entre invocaciones (NullPool), que en serverless
    agota el límite de TiDB con instancias congeladas.
    """
    global _engine, _engine_ready
    if _engine_ready:
        return _engine
    url = os.getenv("BACKEND_DATABASE_URL", "") or os.getenv("DATABASE_URL", "")
    if url:
        # Neon/Heroku entregan postgres://; SQLAlchemy 2 exige postgresql://
        if url.startswith("postgres://"):
            url = "postgresql://" + url[len("postgres://"):]
        try:
            from sqlalchemy.pool import NullPool

            connect_args = {}
            if url.startswith(("mysql", "mariadb")):
                # Sin timeouts, una conexión a TiDB saturada cuelga
                # la invocación hasta el límite de la plataforma y
                # el cliente aborta sin que el reintento progrese.
                connect_args = {
                    "connect_timeout": 10,
                    "read_timeout": 20,
                    "write_timeout": 20,
                }
            engine = create_engine(url, poolclass=NullPool, connect_args=connect_args)
            _ensure_tables(engine)
            _engine = engine
            _engine_ready = True
            logger.info("Base de datos de cuentas inicializada.")
            return _engine
        except Exception as exc:
            logger.error("No se pudo inicializar la base de datos de cuentas: %s", exc)
            _engine = None
            _engine_ready = False
            return None
    if is_development():
        path = os.path.join(tempfile.gettempdir(), "evaluate-dev-accounts.db")
        _engine = create_engine(f"sqlite:///{path}")
        _ensure_tables(_engine)
        _engine_ready = True
        logger.warning(
            "APP_ENV=development sin DATABASE_URL: cuentas en SQLite temporal (%s). "
            "No usar en producción.", path,
        )
        return _engine
    logger.warning("Sin DATABASE_URL: el login por código no estará disponible (503).")
    return None


def reset_engine_for_tests(engine=None):
    """Solo tests: sustituye el motor y crea las tablas."""
    global _engine, _engine_ready
    _engine = engine
    _engine_ready = True
    if engine is not None:
        _ensure_tables(engine)


def _ensure_tables(engine) -> None:
    # MySQL/TiDB no admite TEXT en claves sin longitud: usar VARCHAR en las
    # columnas indexadas y LONGTEXT para los JSON solo en MySQL.
    is_mysql = engine.dialect.name in ("mysql", "mariadb")
    json_type = "LONGTEXT" if is_mysql else "TEXT"
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE IF NOT EXISTS accounts ("
            "id VARCHAR(64) PRIMARY KEY, email VARCHAR(320) UNIQUE, "
            "phone VARCHAR(32) UNIQUE, first_name VARCHAR(120), "
            "last_name VARCHAR(120), created_at VARCHAR(40))"
        ))
        conn.execute(text(
            "CREATE TABLE IF NOT EXISTS login_codes ("
            "id VARCHAR(64) PRIMARY KEY, contact_key VARCHAR(360), "
            "account_id VARCHAR(64), channel VARCHAR(16), "
            "code_hash VARCHAR(128), expires_at VARCHAR(40), "
            "attempts INTEGER, used_at VARCHAR(40), "
            "verified_at VARCHAR(40), created_at VARCHAR(40), ip VARCHAR(64))"
        ))
        conn.execute(text(
            "CREATE TABLE IF NOT EXISTS account_progress ("
            f"account_id VARCHAR(64) PRIMARY KEY, progress_json {json_type}, "
            f"cv_json {json_type}, report_json {json_type}, "
            "updated_at VARCHAR(40))"
        ))
        # EV-31: migración tolerante para bases ya creadas. La marca
        # persistente de WhatsApp confirmado vive en la cuenta (antes
        # la verificación moría al consumirse el código) y cada código
        # guarda su finalidad (acceso o registro) para que un código
        # nuevo de una finalidad no deje huérfano el de la otra.
        _add_column_if_missing(conn, "accounts", "whatsapp_verified_at", "VARCHAR(40)")
        _add_column_if_missing(conn, "login_codes", "purpose", "VARCHAR(16)")
        # EV-32: tumba del borrado. Al borrar los datos se guarda el
        # hash del token usado: un PUT tardío con ese token (debounce
        # o pestaña que aún no procesó el cierre) no recrea el
        # snapshot borrado. Un acceso nuevo emite otro token.
        _add_column_if_missing(conn, "accounts", "deleted_token_hash", "VARCHAR(128)")
        _add_column_if_missing(conn, "accounts", "data_deleted_at", "VARCHAR(40)")


def _add_column_if_missing(conn, table: str, column: str, definition: str) -> None:
    from sqlalchemy import inspect as sa_inspect

    try:
        existing = {c["name"] for c in sa_inspect(conn).get_columns(table)}
    except Exception:
        existing = set()
    if column in existing:
        return
    try:
        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {definition}"))
    except Exception as exc:  # columna ya presente (carrera entre instancias)
        if "exist" not in str(exc).lower() and "duplicate" not in str(exc).lower():
            raise


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat()


def _parse_iso(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# Contactos
# ---------------------------------------------------------------------------

def normalize_email(email: str) -> str:
    return (email or "").strip().lower()


def normalize_phone(whatsapp: str) -> str:
    """Forma canónica del WhatsApp.

    España por defecto: 9 dígitos sin prefijo -> +34XXXXXXXXX (feedback
    real: nadie escribe el +34). Otro prefijo internacional (+351…,
    00351…) se respeta. Las cuentas existentes ya guardan +34…, así
    que el acceso con 9 dígitos encuentra la misma cuenta.
    """
    compact = re.sub(r"[\s().-]", "", (whatsapp or "").strip())
    if not compact:
        return ""
    if compact.startswith("00"):
        return "+" + compact[2:]
    if compact.startswith("+"):
        return compact
    if compact.isdigit():
        if re.match(r"^[6789]\d{8}$", compact):
            return "+34" + compact
        if re.match(r"^34[6789]\d{8}$", compact):
            return "+" + compact
    return compact


def contact_key_for(email: str, whatsapp: str) -> Optional[str]:
    email = normalize_email(email)
    if email:
        return f"email:{email}"
    phone = normalize_phone(whatsapp)
    if phone:
        return f"whatsapp:{phone}"
    return None


def validate_login_contact(email: str, whatsapp: str) -> Dict[str, str]:
    """Mismo estilo de errores por campo que EV-02."""
    errors: Dict[str, str] = {}
    email_n = normalize_email(email)
    phone_n = normalize_phone(whatsapp)
    if not email_n and not phone_n:
        msg = "Deja al menos un medio de contacto: correo o WhatsApp."
        errors["email"] = msg
        errors["whatsapp"] = msg
        errors["contact"] = msg
        return errors
    if email_n and not _EMAIL_RE.match(email_n):
        errors["email"] = "Escribe un correo válido, por ejemplo nombre@correo.com."
    if phone_n and not _E164_RE.match(phone_n):
        errors["whatsapp"] = "Escribe tu número de 9 dígitos, por ejemplo 600 000 000. Si es de otro país, añade el prefijo, por ejemplo +351 912 345 678."
    return errors


# ---------------------------------------------------------------------------
# Cuentas
# ---------------------------------------------------------------------------

def find_account_by_contact(engine, email: str, whatsapp: str) -> Optional[Dict[str, Any]]:
    email_n = normalize_email(email)
    phone_n = normalize_phone(whatsapp)
    with engine.connect() as conn:
        row = None
        if email_n:
            row = conn.execute(
                text("SELECT * FROM accounts WHERE email = :v"), {"v": email_n}
            ).fetchone()
        if row is None and phone_n:
            row = conn.execute(
                text("SELECT * FROM accounts WHERE phone = :v"), {"v": phone_n}
            ).fetchone()
    return dict(row._mapping) if row else None


def find_account_by_id(engine, account_id: str) -> Optional[Dict[str, Any]]:
    with engine.connect() as conn:
        row = conn.execute(
            text("SELECT * FROM accounts WHERE id = :v"), {"v": account_id}
        ).fetchone()
    return dict(row._mapping) if row else None


def create_or_link_account(engine, first_name: str, last_name: str,
                           email: str, whatsapp: str,
                           authenticated_account_id=None):
    """Crea la cuenta o enlaza el contacto con la existente.

    Devuelve (cuenta, ya_existia). Señalar la cuenta existente es
    imprescindible: el registro no debe emitir sesión de una cuenta
    ajena solo por conocer su correo o WhatsApp (EV-23).
    """
    email_n = normalize_email(email) or None
    phone_n = normalize_phone(whatsapp) or None
    account = find_account_by_contact(engine, email_n or "", phone_n or "")
    now = _iso(_now())
    if account:
        # EV-23: sin sesión válida de esta misma cuenta, el registro
        # no toca su perfil ni sus canales: conocer el contacto de
        # otra persona no da ningún derecho sobre su cuenta.
        if authenticated_account_id != account["id"]:
            return account, True
        updates = {}
        if email_n and not account.get("email"):
            updates["email"] = email_n
        if phone_n and phone_n != account.get("phone"):
            # EV-31: la propia cuenta (sesión válida de esta cuenta)
            # puede corregir su WhatsApp; la marca de confirmado era
            # del número anterior y se reinicia. Nunca se toma el
            # número de otra cuenta.
            owner = find_account_by_contact(engine, "", phone_n)
            if not owner or owner["id"] == account["id"]:
                updates["phone"] = phone_n
                updates["whatsapp_verified_at"] = None
        if first_name:
            updates["first_name"] = first_name
        if last_name:
            updates["last_name"] = last_name
        if updates:
            assignments = ", ".join(f"{k} = :{k}" for k in updates)
            with engine.begin() as conn:
                conn.execute(
                    text(f"UPDATE accounts SET {assignments} WHERE id = :id"),
                    {**updates, "id": account["id"]},
                )
            account.update(updates)
        return account, True
    account_id = f"acc_{uuid.uuid4().hex}"
    with engine.begin() as conn:
        conn.execute(
            text("INSERT INTO accounts (id, email, phone, first_name, last_name, created_at) "
                 "VALUES (:id, :email, :phone, :fn, :ln, :created)"),
            {"id": account_id, "email": email_n, "phone": phone_n,
             "fn": first_name or None, "ln": last_name or None, "created": now},
        )
    return ({"id": account_id, "email": email_n, "phone": phone_n,
             "first_name": first_name, "last_name": last_name, "created_at": now}, False)


def public_account(account: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": account.get("id"),
        "email": account.get("email"),
        "whatsapp": account.get("phone"),
        "firstName": account.get("first_name"),
        "lastName": account.get("last_name"),
        # EV-31: marca persistente de WhatsApp confirmado.
        "whatsappVerified": bool(account.get("phone") and account.get("whatsapp_verified_at")),
    }


# ---------------------------------------------------------------------------
# Códigos de acceso
# ---------------------------------------------------------------------------

def hash_code(contact_key: str, code: str) -> str:
    return hmac.new(
        SECRET_KEY.encode(), f"{contact_key}:{code}".encode(), hashlib.sha256
    ).hexdigest()


def generate_code() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


# EV-26: códigos de registro «EV-XXXXXX» para confirmar el WhatsApp
# durante el registro. Alfabeto sin caracteres ambiguos (sin I, L, O,
# 0 ni 1) porque el equipo los transcribe desde el mensaje recibido.
_REGISTRATION_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"


def generate_registration_code() -> str:
    suffix = "".join(secrets.choice(_REGISTRATION_CODE_ALPHABET) for _ in range(6))
    return f"EV-{suffix}"


def normalize_code(code: str) -> str:
    """Forma canónica de un código: 6 dígitos o «EV-XXXXXX».

    Acepta espacios y guiones accidentales al pegar y minúsculas:
    «ev 0skugj», «EV0SKUGJ» y «EV-0SKUGJ» son el mismo código.
    """
    compact = re.sub(r"[\s-]", "", (code or "").strip().upper())
    if re.fullmatch(r"\d{6}", compact):
        return compact
    match = re.fullmatch(r"EV([A-Z0-9]{6})", compact)
    if match:
        return f"EV-{match.group(1)}"
    return (code or "").strip().upper()


class RateLimitError(Exception):
    def __init__(self, retry_after: int):
        self.retry_after = retry_after


# EV-31: finalidades de código. Acceso (6 dígitos) y registro
# («EV-XXXXXX») comparten tabla y límites horarios, pero la espera
# de reenvío y la búsqueda del código vigente son por finalidad:
# emitir un código de acceso no debe dejar huérfano un EV- ya
# verificado, ni al revés. Las filas anteriores a EV-31 no tienen
# finalidad guardada y cuentan como acceso.
PURPOSE_LOGIN = "login"
PURPOSE_REGISTRATION = "registration"


def purpose_for_code(code: str) -> str:
    return PURPOSE_REGISTRATION if normalize_code(code).startswith("EV-") else PURPOSE_LOGIN


def _purpose_filter(purpose: str) -> str:
    if purpose == PURPOSE_REGISTRATION:
        return "purpose = :purpose"
    return "(purpose IS NULL OR purpose = :purpose)"


def _create_code(engine, account_id: str, contact_key: str,
                 channel: str, ip: str, code: str, purpose: str) -> str:
    """Crea un código aplicando espera de reenvío y límites por hora.

    EV-31: la espera de reenvío se aplica por finalidad; el límite
    de códigos por hora y contacto (y por IP) sigue compartido.
    """
    now = _now()
    with engine.connect() as conn:
        last = conn.execute(
            text("SELECT created_at FROM login_codes WHERE contact_key = :ck "
                 f"AND {_purpose_filter(purpose)} "
                 "ORDER BY created_at DESC LIMIT 1"),
            {"ck": contact_key, "purpose": purpose},
        ).fetchone()
        if last:
            last_dt = _parse_iso(dict(last._mapping).get("created_at"))
            if last_dt and (now - last_dt).total_seconds() < RESEND_WAIT_SECONDS:
                raise RateLimitError(RESEND_WAIT_SECONDS - int((now - last_dt).total_seconds()))
        hour_ago = _iso(now - timedelta(hours=1))

        def _retry_after(column: str, value: str) -> int:
            # EV-27: la ventana es deslizante; el límite se levanta
            # cuando el código más antiguo de la ventana sale de
            # ella. retry_after es ese tiempo real, no 3600 fijos.
            oldest = conn.execute(
                text(f"SELECT MIN(created_at) AS oldest FROM login_codes "
                     f"WHERE {column} = :v AND created_at >= :since"),
                {"v": value, "since": hour_ago},
            ).fetchone()
            oldest_dt = _parse_iso(dict(oldest._mapping).get("oldest")) if oldest else None
            if not oldest_dt:
                return 3600
            remaining = int((oldest_dt + timedelta(hours=1) - now).total_seconds())
            return max(1, remaining)

        count_contact = conn.execute(
            text("SELECT COUNT(*) AS c FROM login_codes WHERE contact_key = :ck AND created_at >= :since"),
            {"ck": contact_key, "since": hour_ago},
        ).fetchone()
        if count_contact and dict(count_contact._mapping)["c"] >= MAX_CODES_PER_HOUR:
            raise RateLimitError(_retry_after("contact_key", contact_key))
        if ip:
            count_ip = conn.execute(
                text("SELECT COUNT(*) AS c FROM login_codes WHERE ip = :ip AND created_at >= :since"),
                {"ip": ip, "since": hour_ago},
            ).fetchone()
            if count_ip and dict(count_ip._mapping)["c"] >= MAX_CODES_PER_IP_HOUR:
                raise RateLimitError(_retry_after("ip", ip))
    code = normalize_code(code)
    with engine.begin() as conn:
        conn.execute(
            text("INSERT INTO login_codes (id, contact_key, account_id, channel, code_hash, "
                 "expires_at, attempts, used_at, verified_at, created_at, ip, purpose) "
                 "VALUES (:id, :ck, :acc, :ch, :hash, :exp, 0, NULL, NULL, :created, :ip, :purpose)"),
            {"id": uuid.uuid4().hex, "ck": contact_key, "acc": account_id, "ch": channel,
             "hash": hash_code(contact_key, code),
             "exp": _iso(now + timedelta(minutes=CODE_TTL_MINUTES)),
             "created": _iso(now), "ip": ip or None, "purpose": purpose},
        )
    return code


def create_login_code(engine, account_id: str, contact_key: str,
                      channel: str, ip: str) -> str:
    """Código de acceso de 6 dígitos (correo o WhatsApp)."""
    return _create_code(engine, account_id, contact_key, channel, ip, generate_code(), PURPOSE_LOGIN)


def create_registration_code(engine, account_id: str, contact_key: str,
                             channel: str, ip: str) -> str:
    """EV-26: código de registro «EV-XXXXXX» para confirmar el WhatsApp.

    Mismos límites que el código de acceso: caducidad de 10 minutos,
    5 intentos y límites de emisión por hora (EV-31: la espera de
    reenvío es por finalidad).
    """
    return _create_code(engine, account_id, contact_key, channel, ip, generate_registration_code(), PURPOSE_REGISTRATION)


def _latest_code(engine, contact_key: str, purpose: str = PURPOSE_LOGIN) -> Optional[Dict[str, Any]]:
    # EV-31: el código vigente se busca dentro de su finalidad.
    with engine.connect() as conn:
        row = conn.execute(
            text("SELECT * FROM login_codes WHERE contact_key = :ck AND used_at IS NULL "
                 f"AND {_purpose_filter(purpose)} "
                 "ORDER BY created_at DESC LIMIT 1"),
            {"ck": contact_key, "purpose": purpose},
        ).fetchone()
    return dict(row._mapping) if row else None


def check_code(engine, contact_key: str, code: str) -> Optional[Dict[str, Any]]:
    """Comprueba un código. Devuelve la fila si es válido; None si no.

    Cuenta intentos y respeta caducidad. No marca el código como usado:
    eso lo hace consume_code (email) o mark_verified (WhatsApp).
    EV-31: la finalidad se deduce del formato (EV- → registro;
    6 dígitos → acceso) y solo se compara con el código vigente de
    esa finalidad.
    """
    row = _latest_code(engine, contact_key, purpose_for_code(code))
    if not row:
        return None
    now = _now()
    expires = _parse_iso(row.get("expires_at"))
    if not expires or expires < now:
        return None
    if (row.get("attempts") or 0) >= CODE_MAX_ATTEMPTS:
        return None
    expected = row.get("code_hash") or ""
    candidate = hash_code(contact_key, normalize_code(code))
    if not hmac.compare_digest(expected, candidate):
        with engine.begin() as conn:
            conn.execute(
                text("UPDATE login_codes SET attempts = attempts + 1 WHERE id = :id"),
                {"id": row["id"]},
            )
        return None
    return row


def consume_code(engine, code_id: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE login_codes SET used_at = :now WHERE id = :id"),
            {"now": _iso(_now()), "id": code_id},
        )


def mark_verified(engine, code_id: str) -> None:
    """WhatsApp: el código llegó desde el número; válido 10 min para canjear.

    EV-31: además de marcar el código, guarda la marca persistente
    de WhatsApp confirmado en la cuenta cuyo teléfono es el del
    código. La marca sobrevive al canje del código: tras recargar o
    en otra sesión la cuenta sigue constando como confirmada.
    """
    now = _now()
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE login_codes SET verified_at = :now, expires_at = :exp WHERE id = :id"),
            {"now": _iso(now), "exp": _iso(now + timedelta(minutes=CODE_TTL_MINUTES)), "id": code_id},
        )
        row = conn.execute(
            text("SELECT account_id, contact_key, channel FROM login_codes WHERE id = :id"),
            {"id": code_id},
        ).fetchone()
        if row:
            data = dict(row._mapping)
            contact_key = data.get("contact_key") or ""
            if data.get("channel") == "whatsapp" and contact_key.startswith("whatsapp:"):
                phone = contact_key.split(":", 1)[1]
                conn.execute(
                    text("UPDATE accounts SET whatsapp_verified_at = :now "
                         "WHERE id = :id AND phone = :phone"),
                    {"now": _iso(now), "id": data.get("account_id"), "phone": phone},
                )


def find_verified_code(engine, contact_key: str, purpose: str = PURPOSE_LOGIN) -> Optional[Dict[str, Any]]:
    """EV-31: código verificado sin consumir de la finalidad pedida."""
    row = _latest_code(engine, contact_key, purpose)
    if not row or not row.get("verified_at"):
        return None
    expires = _parse_iso(row.get("expires_at"))
    if not expires or expires < _now():
        return None
    return row


# ---------------------------------------------------------------------------
# Progreso por cuenta
# ---------------------------------------------------------------------------

def get_progress(engine, account_id: str) -> Dict[str, Any]:
    with engine.connect() as conn:
        row = conn.execute(
            text("SELECT * FROM account_progress WHERE account_id = :id"),
            {"id": account_id},
        ).fetchone()
    if not row:
        return {"progress": None, "cv": None, "report": None, "updated_at": None}
    data = dict(row._mapping)

    def _load(value):
        if value is None:
            return None
        return json.loads(value) if isinstance(value, str) else value

    return {
        "progress": _load(data.get("progress_json")),
        "cv": _load(data.get("cv_json")),
        "report": _load(data.get("report_json")),
        "updated_at": data.get("updated_at"),
    }


# EV-39: centinela para distinguir «no tocar» de «guardar nulo».
# Un PUT completo del frontend trae siempre progress/cv/report;
# si report viene nulo es porque esa cuenta no tiene informe, y
# conservar el anterior dejaba el informe de otra persona en la
# fila tras sustituir un snapshot ajeno en recuperación. El
# guardado parcial de /api/analyze (solo report) sigue fusionando
# porque no pasa progress ni cv.
_UNSET = object()


def save_progress(engine, account_id: str, progress=_UNSET, cv=_UNSET, report=_UNSET) -> None:
    current = get_progress(engine, account_id)
    merged = {
        "progress": progress if progress is not _UNSET else current["progress"],
        "cv": cv if cv is not _UNSET else current["cv"],
        "report": report if report is not _UNSET else current["report"],
    }
    now = _iso(_now())
    with engine.begin() as conn:
        existing = conn.execute(
            text("SELECT account_id FROM account_progress WHERE account_id = :id"),
            {"id": account_id},
        ).fetchone()
        params = {
            "id": account_id,
            "p": json.dumps(merged["progress"]) if merged["progress"] is not None else None,
            "c": json.dumps(merged["cv"]) if merged["cv"] is not None else None,
            "r": json.dumps(merged["report"]) if merged["report"] is not None else None,
            "now": now,
        }
        if existing:
            conn.execute(
                text("UPDATE account_progress SET progress_json = :p, cv_json = :c, "
                     "report_json = :r, updated_at = :now WHERE account_id = :id"),
                params,
            )
        else:
            conn.execute(
                text("INSERT INTO account_progress (account_id, progress_json, cv_json, report_json, updated_at) "
                     "VALUES (:id, :p, :c, :r, :now)"),
                params,
            )


def token_hash(token: str) -> str:
    """Hash de un token de sesión (nunca se guarda el token)."""
    import hashlib

    return hashlib.sha256((token or "").encode()).hexdigest()


def delete_account_data(engine, account_id: str, deleted_token: str = "") -> None:
    """Borra progreso, CV, informe y códigos. La cuenta queda vacía.

    EV-32: guarda la tumba del borrado (hash del token usado) para
    que un PUT tardío con ese token no recree el snapshot borrado.
    """
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM account_progress WHERE account_id = :id"), {"id": account_id})
        conn.execute(text("DELETE FROM login_codes WHERE account_id = :id"), {"id": account_id})
        conn.execute(
            text("UPDATE accounts SET deleted_token_hash = :h, data_deleted_at = :now WHERE id = :id"),
            {"h": token_hash(deleted_token) if deleted_token else None,
             "now": _iso(_now()), "id": account_id},
        )


def is_deleted_token(engine, account_id: str, token: str) -> bool:
    """¿Este token es el que borró los datos de la cuenta? (EV-32)"""
    if not token:
        return False
    account = find_account_by_id(engine, account_id)
    stored = (account or {}).get("deleted_token_hash")
    return bool(stored) and hmac.compare_digest(str(stored), token_hash(token))
