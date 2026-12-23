# backend/accounts.py
"""
Cuentas, códigos de acceso sin contraseña y progreso de cada cuenta.

Persistencia con SQL portable (MySQL/TiDB y SQLite) sobre DATABASE_URL.
Sin DATABASE_URL:
- APP_ENV=development: SQLite en archivo temporal (solo pruebas locales).
- Producción: los endpoints responden 503.

Los códigos nunca se guardan en claro: se almacena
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
import unicodedata
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Tuple

from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError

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
# Los códigos guardan la IP: pasados 30 días se borran.
CODE_RETENTION_DAYS = 30

MAX_NAME_LENGTH = 120
MAX_EMAIL_LENGTH = 254

# Súbelo al cambiar tablas, columnas o índices: así el arranque en
# frío solo hace una consulta cuando la base ya está al día.
SCHEMA_VERSION = 2

_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$")

_engine = None
_engine_ready = False


def app_env() -> str:
    return (os.getenv("APP_ENV") or "production").strip().lower()


def is_development() -> bool:
    return app_env() == "development"


def get_engine():
    """Motor SQLAlchemy perezoso y único. None si no hay base de datos usable.

    Un fallo al inicializar no se guarda: la siguiente petición lo
    reintenta. El pool no retiene conexiones entre invocaciones
    (NullPool), porque en serverless las instancias congeladas agotan
    el límite de conexiones de TiDB.
    """
    global _engine, _engine_ready
    if _engine_ready:
        return _engine
    url = os.getenv("BACKEND_DATABASE_URL", "") or os.getenv("DATABASE_URL", "")
    if url:
        try:
            from sqlalchemy.pool import NullPool

            connect_args = {}
            if url.startswith(("mysql", "mariadb")):
                # Sin límites de tiempo, una base saturada cuelga la función.
                connect_args = {"connect_timeout": 10, "read_timeout": 20, "write_timeout": 20}
            # hide_parameters: los errores de SQL no llevan datos personales a los registros.
            engine = create_engine(url, poolclass=NullPool, connect_args=connect_args, hide_parameters=True)
            _ensure_tables(engine)
            _engine = engine
            _engine_ready = True
            return _engine
        except Exception as exc:
            logger.error("No se pudo inicializar la base de datos: %s", type(exc).__name__)
            _engine = None
            _engine_ready = False
            return None
    if is_development():
        path = os.path.join(tempfile.gettempdir(), "evaluate-dev-accounts.db")
        _engine = create_engine(f"sqlite:///{path}", hide_parameters=True)
        _ensure_tables(_engine)
        _engine_ready = True
        logger.warning("APP_ENV=development sin DATABASE_URL: datos en SQLite temporal (%s).", path)
        return _engine
    logger.warning("Sin DATABASE_URL: la API responderá 503.")
    return None


def reset_engine_for_tests(engine=None):
    """Solo tests: sustituye el motor y crea las tablas."""
    global _engine, _engine_ready
    _engine = engine
    _engine_ready = True
    if engine is not None:
        _ensure_tables(engine)


# ---------------------------------------------------------------------------
# Esquema
# ---------------------------------------------------------------------------

_ACCOUNT_COLUMNS = {
    "whatsapp_verified_at": "VARCHAR(40)",
    "deleted_token_hash": "VARCHAR(128)",
    "data_deleted_at": "VARCHAR(40)",
    "recovery_code_hash": "VARCHAR(128)",
    "recovery_created_at": "VARCHAR(40)",
    "recovery_attempts": "INTEGER",
    "recovery_attempt_window": "VARCHAR(40)",
    "email_verified_at": "VARCHAR(40)",
    "session_version": "INTEGER",
}

_INDEXES = {
    "idx_login_codes_contact": ("login_codes", "contact_key, created_at"),
    "idx_login_codes_ip": ("login_codes", "ip, created_at"),
    "idx_login_codes_account": ("login_codes", "account_id"),
    "idx_reports_user": ("employability_reports", "user_id"),
    "idx_consents_user": ("user_consents", "user_id"),
    "idx_feedback_user": ("feedback_ia", "user_id"),
}


def table_statements(dialect_name: str) -> list:
    """DDL de todas las tablas, válido en MySQL/TiDB y SQLite.

    MySQL no admite TEXT en claves sin longitud: las columnas con
    índice son VARCHAR y los JSON van en LONGTEXT.
    """
    long_text = "LONGTEXT" if dialect_name in ("mysql", "mariadb") else "TEXT"
    extra_account = "".join(f", {name} {kind}" for name, kind in _ACCOUNT_COLUMNS.items())
    return [
        "CREATE TABLE IF NOT EXISTS accounts ("
        "id VARCHAR(64) PRIMARY KEY, email VARCHAR(320) UNIQUE, "
        "phone VARCHAR(32) UNIQUE, first_name VARCHAR(120), "
        f"last_name VARCHAR(120), created_at VARCHAR(40){extra_account})",
        "CREATE TABLE IF NOT EXISTS login_codes ("
        "id VARCHAR(64) PRIMARY KEY, contact_key VARCHAR(360), "
        "account_id VARCHAR(64), channel VARCHAR(16), "
        "code_hash VARCHAR(128), expires_at VARCHAR(40), "
        "attempts INTEGER, used_at VARCHAR(40), "
        "verified_at VARCHAR(40), created_at VARCHAR(40), ip VARCHAR(64))",
        "CREATE TABLE IF NOT EXISTS account_progress ("
        f"account_id VARCHAR(64) PRIMARY KEY, progress_json {long_text}, "
        f"cv_json {long_text}, report_json {long_text}, updated_at VARCHAR(40))",
        # Informes, consentimientos y valoraciones (antes creadas a mano).
        "CREATE TABLE IF NOT EXISTS users ("
        "id VARCHAR(64) PRIMARY KEY, email VARCHAR(320), "
        "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS employability_reports ("
        "id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(64), "
        f"employability_score INTEGER, level VARCHAR(32), report_json {long_text}, "
        "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS user_consents ("
        "id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(64) NOT NULL, "
        "data_consent INTEGER NOT NULL DEFAULT 0, gdpr_consent INTEGER NOT NULL DEFAULT 0, "
        "consent_version VARCHAR(64), consent_ts VARCHAR(40), "
        "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE IF NOT EXISTS feedback_ia ("
        "id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(64), rating VARCHAR(64), "
        "comment TEXT, timestamp VARCHAR(40))",
        "CREATE TABLE IF NOT EXISTS evaluate_schema (version INTEGER PRIMARY KEY)",
    ]


def _schema_is_current(engine) -> bool:
    try:
        with engine.connect() as conn:
            row = conn.execute(
                text("SELECT version FROM evaluate_schema WHERE version = :v"), {"v": SCHEMA_VERSION}
            ).fetchone()
        return row is not None
    except Exception:
        return False


def _ensure_tables(engine) -> None:
    """Crea o actualiza el esquema. Con la base al día cuesta una consulta.

    Cada paso va en su transacción: en MySQL el DDL confirma por su
    cuenta, y un paso que otra instancia ya aplicó no debe parar el resto.
    """
    if _schema_is_current(engine):
        return
    from sqlalchemy import inspect as sa_inspect

    statements = table_statements(engine.dialect.name)
    # Las tres primeras tablas son imprescindibles: si fallan, no hay servicio.
    for statement in statements[:3]:
        with engine.begin() as conn:
            conn.execute(text(statement))
    for statement in statements[3:]:
        _tolerant(engine, statement)
    try:
        inspector = sa_inspect(engine)
        existing = {c["name"] for c in inspector.get_columns("accounts")}
        present = set()
        for table in {table for table, _ in _INDEXES.values()}:
            try:
                present |= {ix["name"] for ix in inspector.get_indexes(table)}
            except Exception:
                pass
    except Exception:
        existing, present = set(), set()
    # Bases creadas con versiones anteriores: columnas e índices que faltan.
    for name, kind in _ACCOUNT_COLUMNS.items():
        if name not in existing:
            _tolerant(engine, f"ALTER TABLE accounts ADD COLUMN {name} {kind}")
    for name, (table, columns) in _INDEXES.items():
        if name not in present:
            _tolerant(engine, f"CREATE INDEX {name} ON {table} ({columns})")
    # La versión solo se anota si las columnas nuevas están de verdad:
    # si no, el siguiente arranque lo vuelve a intentar.
    with engine.connect() as conn:
        conn.execute(text(f"SELECT {', '.join(_ACCOUNT_COLUMNS)} FROM accounts WHERE 1 = 0"))
    _tolerant(engine, f"INSERT INTO evaluate_schema (version) VALUES ({int(SCHEMA_VERSION)})")
    logger.info("Esquema de base de datos revisado (versión %s).", SCHEMA_VERSION)


def _tolerant(engine, statement: str) -> bool:
    """Ejecuta un paso que puede estar ya aplicado. Devuelve si se aplicó."""
    try:
        with engine.begin() as conn:
            conn.execute(text(statement))
        return True
    except Exception as exc:
        logger.info("Paso omitido (%s): %s", type(exc).__name__, statement.split("(")[0].strip())
        return False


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
# Contactos e identidad
# ---------------------------------------------------------------------------

def normalize_email(email: str) -> str:
    return (email or "").strip().lower()


def is_valid_email(email: str) -> bool:
    email = normalize_email(email)
    return bool(email) and len(email) <= MAX_EMAIL_LENGTH and bool(_EMAIL_RE.match(email))


def contact_key_for(email: str) -> Optional[str]:
    email = normalize_email(email)
    return f"email:{email}" if email else None


def validate_login_contact(email: str, whatsapp: str = "") -> Dict[str, str]:
    """Acceso solo por correo.

    WhatsApp ya no es canal de acceso: si llega un número sin correo
    se responde con el aviso de migración, sin revelar si existe una
    cuenta con ese número.
    """
    errors: Dict[str, str] = {}
    if not normalize_email(email):
        errors["email"] = "Escribe tu correo electrónico para acceder."
        if (whatsapp or "").strip():
            errors["contact"] = (
                "Ya no usamos WhatsApp para acceder. Entra con tu correo; "
                "si tu cuenta se creó solo con WhatsApp, escríbenos a "
                "hola@teamworkz.co y te ayudamos a pasarla a correo sin "
                "perder tu evaluación."
            )
        else:
            errors["contact"] = errors["email"]
        return errors
    if not is_valid_email(email):
        errors["email"] = "Escribe un correo válido, por ejemplo nombre@correo.com."
    return errors


def digits_only(value: Any) -> str:
    digits = "".join(ch for ch in str(value or "") if ch.isdigit())
    return digits[2:] if digits.startswith("00") else digits


def normalize_name(value: Any) -> str:
    """Nombre comparable: sin espacios repetidos ni diferencias de mayúsculas."""
    return " ".join(unicodedata.normalize("NFC", str(value or "")).split()).casefold()


def account_full_name(account: Dict[str, Any]) -> str:
    return " ".join(
        f"{account.get('first_name') or ''} {account.get('last_name') or ''}".split()
    )


def _contact_relation(account: Dict[str, Any], email: Any, phone: Any) -> Tuple[bool, bool]:
    """(coincide, contradice) entre un contacto dado y los canales de la cuenta.

    El teléfono solo cuenta en cuentas antiguas creadas con WhatsApp.
    """
    email_n = normalize_email(str(email or ""))
    phone_n = digits_only(phone)
    account_email = normalize_email(str(account.get("email") or ""))
    account_phone = digits_only(account.get("phone"))
    contradicts = bool(
        (email_n and account_email and email_n != account_email)
        or (phone_n and account_phone and phone_n != account_phone)
    )
    matches = bool(
        (email_n and account_email and email_n == account_email)
        or (phone_n and account_phone and phone_n == account_phone)
    )
    return matches, contradicts


def contact_contradicts(account: Dict[str, Any], email: Any = "", phone: Any = "") -> bool:
    return _contact_relation(account, email, phone)[1]


def contact_belongs(account: Dict[str, Any], email: Any = "", phone: Any = "") -> bool:
    """¿El contacto coincide con algún canal de la cuenta sin contradecir ninguno?"""
    matches, contradicts = _contact_relation(account, email, phone)
    return matches and not contradicts


def name_contradicts(account: Dict[str, Any], name: Any) -> bool:
    """¿El nombre dado es distinto del de la cuenta? Sin alguno de los dos, no."""
    account_name = normalize_name(account_full_name(account))
    given = normalize_name(name)
    return bool(account_name and given and account_name != given)


# ---------------------------------------------------------------------------
# Cuentas
# ---------------------------------------------------------------------------

def find_account_by_email(engine, email: str) -> Optional[Dict[str, Any]]:
    email_n = normalize_email(email)
    if not email_n:
        return None
    with engine.connect() as conn:
        row = conn.execute(text("SELECT * FROM accounts WHERE email = :v"), {"v": email_n}).fetchone()
    return dict(row._mapping) if row else None


def find_account_by_id(engine, account_id: str) -> Optional[Dict[str, Any]]:
    with engine.connect() as conn:
        row = conn.execute(text("SELECT * FROM accounts WHERE id = :v"), {"v": account_id}).fetchone()
    return dict(row._mapping) if row else None


def create_or_link_account(engine, first_name: str, last_name: str, email: str,
                           authenticated_account_id: Optional[str] = None
                           ) -> Tuple[Dict[str, Any], bool]:
    """Crea la cuenta por correo o continúa con la de la sesión.

    Devuelve (cuenta, ya_existía). La sesión solo cuenta si es de la
    misma persona: mismo correo, o una cuenta antigua sin correo que lo
    añade ahora. Si el correo es otro, es otra persona en el mismo
    dispositivo y se registra aparte, sin tocar la cuenta de la sesión.
    Conocer un correo ajeno no da ningún derecho sobre su cuenta.
    """
    email_n = normalize_email(email) or None
    now = _iso(_now())
    own = find_account_by_id(engine, authenticated_account_id) if authenticated_account_id else None
    if own:
        own_email = normalize_email(own.get("email") or "")
        if email_n and own_email and own_email != email_n:
            own = None
    if own:
        updates: Dict[str, Any] = {}
        if email_n and not own.get("email"):
            owner = find_account_by_email(engine, email_n)
            if owner and owner["id"] != own["id"]:
                return owner, True
            updates["email"] = email_n
        if first_name:
            updates["first_name"] = first_name
        if last_name:
            updates["last_name"] = last_name
        if updates:
            assignments = ", ".join(f"{k} = :{k}" for k in updates)
            with engine.begin() as conn:
                conn.execute(
                    text(f"UPDATE accounts SET {assignments} WHERE id = :id"),
                    {**updates, "id": own["id"]},
                )
            own.update(updates)
        return own, True
    account = find_account_by_email(engine, email_n or "")
    if account:
        return account, True
    account_id = f"acc_{uuid.uuid4().hex}"
    try:
        with engine.begin() as conn:
            conn.execute(
                text("INSERT INTO accounts (id, email, phone, first_name, last_name, created_at) "
                     "VALUES (:id, :email, NULL, :fn, :ln, :created)"),
                {"id": account_id, "email": email_n,
                 "fn": first_name or None, "ln": last_name or None, "created": now},
            )
    except IntegrityError:
        # Dos registros a la vez con el mismo correo: gana el primero.
        account = find_account_by_email(engine, email_n or "")
        if account:
            return account, True
        raise
    return ({"id": account_id, "email": email_n, "phone": None,
             "first_name": first_name, "last_name": last_name, "created_at": now}, False)


def mark_email_verified(engine, account_id: str) -> bool:
    """Anota que el correo de la cuenta se ha probado con un código.

    Devuelve True solo la primera vez. En ese momento sube la versión
    de sesión y las sesiones anteriores dejan de valer: el registro da
    sesión sin probar el correo, así que cualquier sesión anterior a la
    primera verificación puede ser de otra persona.
    """
    with engine.begin() as conn:
        result = conn.execute(
            text("UPDATE accounts SET email_verified_at = :now, "
                 "session_version = COALESCE(session_version, 0) + 1 "
                 "WHERE id = :id AND email_verified_at IS NULL"),
            {"now": _iso(_now()), "id": account_id},
        )
    return bool(result.rowcount)


def session_version(account) -> int:
    """Versión de sesión vigente de una cuenta (0 si nunca se ha cortado)."""
    try:
        return int((account or {}).get("session_version") or 0)
    except (TypeError, ValueError):
        return 0


def token_version_is_current(account: Dict[str, Any], token_version) -> bool:
    """¿Sigue valiendo una sesión emitida con esa versión? Sin versión cuenta como 0."""
    try:
        return int(token_version or 0) == session_version(account)
    except (TypeError, ValueError):
        return False


def public_account(account: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": account.get("id"),
        "email": account.get("email"),
        "whatsapp": account.get("phone"),
        "firstName": account.get("first_name"),
        "lastName": account.get("last_name"),
        # Marca histórica: WhatsApp ya no se usa para acceder.
        "whatsappVerified": bool(account.get("phone") and account.get("whatsapp_verified_at")),
        # Cuenta antigua sin correo: debe añadirlo.
        "needsEmailMigration": bool(account.get("phone") and not account.get("email")),
        "hasRecoveryCode": bool(account.get("recovery_code_hash")),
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


class RateLimitError(Exception):
    def __init__(self, retry_after: int):
        self.retry_after = retry_after


def _anonymous_key(contact_key: str) -> str:
    """Clave para limitar peticiones de un correo sin cuenta, sin guardar el correo."""
    return "anon:" + hmac.new(SECRET_KEY.encode(), contact_key.encode(), hashlib.sha256).hexdigest()


def purge_old_codes(engine) -> None:
    """Borra los códigos de más de 30 días (guardan la IP)."""
    cutoff = _iso(_now() - timedelta(days=CODE_RETENTION_DAYS))
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM login_codes WHERE created_at < :cutoff"), {"cutoff": cutoff})


def create_login_code(engine, account_id: Optional[str], contact_key: str,
                      channel: str, ip: str) -> Optional[str]:
    """Registra la petición y devuelve un código de 6 dígitos si hay cuenta.

    La espera de reenvío y los límites por hora se aplican igual exista
    o no la cuenta: así la respuesta no revela si el correo está
    registrado. Sin cuenta se guarda solo una huella del correo y no se
    genera ningún código utilizable.
    """
    now = _now()
    stored_key = contact_key if account_id else _anonymous_key(contact_key)
    with engine.connect() as conn:
        last = conn.execute(
            text("SELECT created_at FROM login_codes WHERE contact_key = :ck "
                 "ORDER BY created_at DESC LIMIT 1"),
            {"ck": stored_key},
        ).fetchone()
        if last:
            last_dt = _parse_iso(last[0])
            if last_dt and (now - last_dt).total_seconds() < RESEND_WAIT_SECONDS:
                raise RateLimitError(RESEND_WAIT_SECONDS - int((now - last_dt).total_seconds()))
        hour_ago = _iso(now - timedelta(hours=1))

        def _over_limit(column: str, value: str, limit: int) -> Optional[int]:
            # Ventana deslizante: la espera real es lo que le falta al
            # código más antiguo de la ventana para salir de ella.
            row = conn.execute(
                text(f"SELECT COUNT(*), MIN(created_at) FROM login_codes "
                     f"WHERE {column} = :v AND created_at >= :since"),
                {"v": value, "since": hour_ago},
            ).fetchone()
            if not row or (row[0] or 0) < limit:
                return None
            oldest = _parse_iso(row[1])
            if not oldest:
                return 3600
            return max(1, int((oldest + timedelta(hours=1) - now).total_seconds()))

        wait = _over_limit("contact_key", stored_key, MAX_CODES_PER_HOUR)
        if wait is None and ip:
            wait = _over_limit("ip", ip, MAX_CODES_PER_IP_HOUR)
        if wait is not None:
            raise RateLimitError(wait)
    code = generate_code()
    with engine.begin() as conn:
        conn.execute(
            text("INSERT INTO login_codes (id, contact_key, account_id, channel, code_hash, "
                 "expires_at, attempts, used_at, verified_at, created_at, ip) "
                 "VALUES (:id, :ck, :acc, :ch, :hash, :exp, 0, NULL, NULL, :created, :ip)"),
            {"id": uuid.uuid4().hex, "ck": stored_key, "acc": account_id, "ch": channel,
             "hash": hash_code(stored_key, code),
             "exp": _iso(now + timedelta(minutes=CODE_TTL_MINUTES)),
             "created": _iso(now), "ip": ip or None},
        )
    return code if account_id else None


def check_code(engine, contact_key: str, code: str) -> Optional[Dict[str, Any]]:
    """Comprueba un código. Devuelve su fila si es válido; None si no.

    Solo vale el último código sin usar del contacto. Cada intento se
    cuenta antes de comparar y en una sola sentencia, para que varias
    peticiones a la vez no se salten el límite.
    """
    with engine.connect() as conn:
        found = conn.execute(
            text("SELECT * FROM login_codes WHERE contact_key = :ck AND used_at IS NULL "
                 "ORDER BY created_at DESC LIMIT 1"),
            {"ck": contact_key},
        ).fetchone()
    if not found:
        return None
    row = dict(found._mapping)
    expires = _parse_iso(row.get("expires_at"))
    if not expires or expires < _now():
        return None
    with engine.begin() as conn:
        counted = conn.execute(
            text("UPDATE login_codes SET attempts = COALESCE(attempts, 0) + 1 "
                 "WHERE id = :id AND COALESCE(attempts, 0) < :max AND used_at IS NULL"),
            {"id": row["id"], "max": CODE_MAX_ATTEMPTS},
        )
    if not counted.rowcount:
        return None
    if not hmac.compare_digest(row.get("code_hash") or "", hash_code(contact_key, code)):
        return None
    return row


def consume_code(engine, code_id: str) -> bool:
    """Marca el código como usado. False si otra petición ya lo usó."""
    with engine.begin() as conn:
        result = conn.execute(
            text("UPDATE login_codes SET used_at = :now WHERE id = :id AND used_at IS NULL"),
            {"now": _iso(_now()), "id": code_id},
        )
    return bool(result.rowcount)


# ---------------------------------------------------------------------------
# Código de recuperación personal
# ---------------------------------------------------------------------------

RECOVERY_MAX_ATTEMPTS_PER_HOUR = 10
_RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"


def generate_recovery_code() -> str:
    """Código largo guardado por la persona: EVR-XXXX-XXXX-XXXX."""
    groups = ["".join(secrets.choice(_RECOVERY_ALPHABET) for _ in range(4)) for _ in range(3)]
    return "EVR-" + "-".join(groups)


def normalize_recovery_code(code: str) -> str:
    compact = re.sub(r"[\s-]", "", (code or "").strip().upper())
    if compact.startswith("EVR"):
        compact = compact[3:]
    return compact


def _recovery_hash(account_id: str, code: str) -> str:
    return hmac.new(
        SECRET_KEY.encode(),
        f"recovery:{account_id}:{normalize_recovery_code(code)}".encode(),
        hashlib.sha256,
    ).hexdigest()


def issue_recovery_code(engine, account_id: str) -> str:
    """Emite o rota el código de recuperación. Invalida el anterior."""
    code = generate_recovery_code()
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE accounts SET recovery_code_hash = :h, "
                 "recovery_created_at = :now, recovery_attempts = 0, "
                 "recovery_attempt_window = NULL WHERE id = :id"),
            {"h": _recovery_hash(account_id, code), "now": _iso(_now()), "id": account_id},
        )
    return code


def verify_recovery_code(engine, email: str, code: str) -> Optional[Dict[str, Any]]:
    """Comprueba correo + código de recuperación. Devuelve la cuenta si es válido.

    Límite de 10 intentos por hora y cuenta, contado en una sola
    sentencia antes de comparar.
    """
    account = find_account_by_email(engine, email)
    if not account or not account.get("recovery_code_hash"):
        return None
    now = _now()
    window = _parse_iso(account.get("recovery_attempt_window"))
    with engine.begin() as conn:
        if not window or (now - window).total_seconds() >= 3600:
            conn.execute(
                text("UPDATE accounts SET recovery_attempts = 0, recovery_attempt_window = :w "
                     "WHERE id = :id"),
                {"w": _iso(now), "id": account["id"]},
            )
        counted = conn.execute(
            text("UPDATE accounts SET recovery_attempts = COALESCE(recovery_attempts, 0) + 1 "
                 "WHERE id = :id AND COALESCE(recovery_attempts, 0) < :max"),
            {"id": account["id"], "max": RECOVERY_MAX_ATTEMPTS_PER_HOUR},
        )
    if not counted.rowcount:
        return None
    candidate = _recovery_hash(account["id"], code)
    if not hmac.compare_digest(str(account["recovery_code_hash"]), candidate):
        return None
    return account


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
        if not isinstance(value, str):
            return value
        try:
            return json.loads(value)
        except ValueError:
            return None

    return {
        "progress": _load(data.get("progress_json")),
        "cv": _load(data.get("cv_json")),
        "report": _load(data.get("report_json")),
        "updated_at": data.get("updated_at"),
    }


# Centinela para distinguir «no tocar» de «guardar nulo»: una clave
# ausente conserva lo guardado y una clave nula lo borra.
_UNSET = object()

_PROGRESS_COLUMNS = {"progress": "progress_json", "cv": "cv_json", "report": "report_json"}


def save_progress(engine, account_id: str, progress=_UNSET, cv=_UNSET, report=_UNSET) -> None:
    """Guarda solo las partes indicadas, sin leer antes la fila.

    Actualiza y, si la fila no existe, la crea; si otra petición la
    crea a la vez, vuelve a actualizar.
    """
    given = {"progress": progress, "cv": cv, "report": report}
    values = {
        _PROGRESS_COLUMNS[key]: (json.dumps(value) if value is not None else None)
        for key, value in given.items() if value is not _UNSET
    }
    params = {**values, "id": account_id, "now": _iso(_now())}
    assignments = "".join(f"{column} = :{column}, " for column in values)
    update = text(f"UPDATE account_progress SET {assignments}updated_at = :now WHERE account_id = :id")
    with engine.begin() as conn:
        if conn.execute(update, params).rowcount:
            return
    columns = "".join(f", {column}" for column in values)
    placeholders = "".join(f", :{column}" for column in values)
    try:
        with engine.begin() as conn:
            conn.execute(
                text(f"INSERT INTO account_progress (account_id, updated_at{columns}) "
                     f"VALUES (:id, :now{placeholders})"),
                params,
            )
    except IntegrityError:
        with engine.begin() as conn:
            conn.execute(update, params)


def token_hash(token: str) -> str:
    """Hash de un token de sesión (nunca se guarda el token)."""
    return hashlib.sha256((token or "").encode()).hexdigest()


def delete_account_data(engine, account_id: str, deleted_token: str = "") -> None:
    """Borra progreso, CV, informes, consentimientos, valoraciones, nombre y códigos.

    De la cuenta solo queda el correo, para poder volver a entrar, y la
    marca del borrado con el hash del token usado: un guardado tardío
    con ese token no recrea lo borrado.
    """
    # Cada tabla en su paso: en una base antigua puede faltar alguna.
    for table, column in (
        ("employability_reports", "user_id"), ("user_consents", "user_id"),
        ("feedback_ia", "user_id"), ("users", "id"),
    ):
        try:
            with engine.begin() as conn:
                conn.execute(text(f"DELETE FROM {table} WHERE {column} = :id"), {"id": account_id})
        except Exception as exc:
            logger.warning("No se pudo borrar de %s: %s", table, type(exc).__name__)
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM account_progress WHERE account_id = :id"), {"id": account_id})
        conn.execute(text("DELETE FROM login_codes WHERE account_id = :id"), {"id": account_id})
        conn.execute(
            text("UPDATE accounts SET deleted_token_hash = :h, data_deleted_at = :now, "
                 "first_name = NULL, last_name = NULL, phone = NULL, "
                 "whatsapp_verified_at = NULL, "
                 "recovery_code_hash = NULL, recovery_created_at = NULL, "
                 "recovery_attempts = 0, recovery_attempt_window = NULL WHERE id = :id"),
            {"h": token_hash(deleted_token) if deleted_token else None,
             "now": _iso(_now()), "id": account_id},
        )


def is_deleted_token(account: Dict[str, Any], token: str) -> bool:
    """¿Este token es el que borró los datos de la cuenta?"""
    stored = (account or {}).get("deleted_token_hash")
    return bool(token and stored) and hmac.compare_digest(str(stored), token_hash(token))
