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
import threading
import time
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
# Un aula o una biblioteca salen a internet con la misma IP.
MAX_CODES_PER_IP_HOUR = 30
MAX_REGISTRATIONS_PER_IP_HOUR = 30
# Tope de códigos fallados por contacto en 24 h, entre todos sus códigos.
MAX_FAILED_CODES_PER_DAY = 30
ACCOUNT_TOKEN_DAYS = 7
# Los códigos guardan la IP: pasados 30 días se borran.
CODE_RETENTION_DAYS = 30
# La limpieza recorre filas antiguas: basta con una de cada 50 peticiones.
PURGE_ONE_IN = 50

MAX_NAME_LENGTH = 120
MAX_EMAIL_LENGTH = 254

# Súbelo al cambiar tablas, columnas o índices: así el arranque en
# frío solo hace una consulta cuando la base ya está al día.
SCHEMA_VERSION = 4

# El correo acaba en la cabecera «To» del mensaje. Se prohíbe lo que
# puede alterarla (comas, punto y coma, ángulos, comillas…), no las
# letras con tilde: hay direcciones reales que las llevan.
_EMAIL_CHAR = r"[^\s@,;:<>()\[\]\\\"]"
_EMAIL_RE = re.compile(rf"{_EMAIL_CHAR}+@{_EMAIL_CHAR}+\.[^\s@,;:<>()\[\]\\\".]{{2,}}")

_engine = None
_engine_ready = False
_engine_lock = threading.Lock()


def app_env() -> str:
    return (os.getenv("APP_ENV") or "production").strip().lower()


def is_development() -> bool:
    return app_env() == "development"


def get_engine():
    """Motor SQLAlchemy perezoso y único. None si no hay base de datos usable.

    Un fallo al inicializar no se guarda: la siguiente petición lo
    reintenta. Con MySQL/TiDB cada instancia guarda una sola conexión
    (abrir una con TLS por consulta cuesta más que la consulta) y la
    comprueba antes de usarla, porque una instancia congelada puede
    despertar con la conexión ya cerrada por el servidor.
    """
    if _engine_ready:
        return _engine
    # Las rutas corren en hilos: solo uno crea el motor y revisa el esquema.
    with _engine_lock:
        return _init_engine()


def _init_engine():
    global _engine, _engine_ready
    if _engine_ready:
        return _engine
    url = os.getenv("BACKEND_DATABASE_URL", "") or os.getenv("DATABASE_URL", "")
    if url:
        try:
            # hide_parameters: los errores de SQL no llevan datos personales a los registros.
            options: Dict[str, Any] = {"hide_parameters": True}
            if url.startswith(("mysql", "mariadb")):
                options.update(
                    # Sin límites de tiempo, una base saturada cuelga la función.
                    connect_args={"connect_timeout": 10, "read_timeout": 20, "write_timeout": 20},
                    pool_size=1, max_overflow=2, pool_pre_ping=True, pool_recycle=300,
                )
            engine = create_engine(url, **options)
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
    "last_seen_at": "VARCHAR(40)",
}

# Columnas añadidas después de crear cada tabla.
_ADDED_COLUMNS = {
    "accounts": _ACCOUNT_COLUMNS,
    "account_progress": {"version": "INTEGER"},
}

_INDEXES = {
    "idx_login_codes_contact": ("login_codes", "contact_key, created_at"),
    "idx_login_codes_ip": ("login_codes", "ip, created_at"),
    "idx_login_codes_account": ("login_codes", "account_id"),
    "idx_login_codes_created": ("login_codes", "created_at"),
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
        f"cv_json {long_text}, report_json {long_text}, updated_at VARCHAR(40), "
        "version INTEGER)",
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

    Cada paso va en su transacción, porque en MySQL el DDL confirma por
    su cuenta. Un paso que otra instancia ya aplicó no para el resto;
    cualquier otro fallo en tablas o columnas sí, y la API responde 503
    hasta que se resuelva. La versión solo se anota cuando todos los
    pasos han acabado bien.
    """
    if _schema_is_current(engine):
        return
    from sqlalchemy import inspect as sa_inspect

    for statement in table_statements(engine.dialect.name):
        _apply(engine, statement)
    inspector = sa_inspect(engine)
    # Bases creadas con versiones anteriores: columnas e índices que faltan.
    for table, columns in _ADDED_COLUMNS.items():
        try:
            existing = {column["name"] for column in inspector.get_columns(table)}
        except Exception:
            existing = set()
        for name, kind in columns.items():
            if name not in existing:
                _apply(engine, f"ALTER TABLE {table} ADD COLUMN {name} {kind}")
    complete = True
    for name, (table, columns) in _INDEXES.items():
        # Un índice que falla no deja la API sin servicio (las tablas de
        # informes se crearon a mano en su día), pero sin él la versión
        # no se anota y el siguiente arranque lo reintenta.
        try:
            if not _index_exists(inspector, table, name, columns):
                _apply(engine, f"CREATE INDEX {name} ON {table} ({columns})")
        except Exception as exc:
            complete = False
            logger.error("No se pudo crear el índice %s: %s", name, type(exc).__name__)
    if complete:
        _apply(engine, f"INSERT INTO evaluate_schema (version) VALUES ({int(SCHEMA_VERSION)})")
        logger.info("Esquema de base de datos revisado (versión %s).", SCHEMA_VERSION)


def _index_exists(inspector, table: str, name: str, columns: str) -> bool:
    """¿Existe ya ese índice u otro que empiece por las mismas columnas?

    En producción `user_consents` nació con `idx_user_id (user_id)`:
    otro igual con distinto nombre solo duplicaría trabajo.
    """
    wanted = [column.strip() for column in columns.split(",")]
    try:
        indexes = inspector.get_indexes(table)
    except Exception:
        return False
    return any(
        index.get("name") == name or list(index.get("column_names") or [])[:len(wanted)] == wanted
        for index in indexes
    )


# Códigos de MySQL/TiDB para tabla, columna, índice y fila que ya existen.
_ALREADY_APPLIED_CODES = {1050, 1060, 1061, 1062}


def _already_applied(exc: Exception) -> bool:
    """¿El fallo solo dice que el paso ya estaba hecho?"""
    if isinstance(exc, IntegrityError):
        return True
    original = getattr(exc, "orig", None)
    code = (getattr(original, "args", None) or [None])[0]
    if code in _ALREADY_APPLIED_CODES:
        return True
    message = str(original or "").lower()
    return "already exists" in message or "duplicate column" in message


def _apply(engine, statement: str) -> None:
    """Ejecuta un paso del esquema. Solo tolera que ya estuviera aplicado."""
    try:
        with engine.begin() as conn:
            conn.execute(text(statement))
    except Exception as exc:
        if not _already_applied(exc):
            raise
        logger.info("Paso ya aplicado: %s", statement.split("(")[0].strip())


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
    return bool(email) and len(email) <= MAX_EMAIL_LENGTH and bool(_EMAIL_RE.fullmatch(email))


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


def contact_accepted(account: Dict[str, Any], email: Any = "", phone: Any = "") -> bool:
    """¿El contacto que acompaña a unos datos vale para la cuenta de la sesión?

    Manda la cuenta: nada puede contradecirla y algún canal debe
    coincidir. Una cuenta antigua sin correo no tiene con qué comparar
    el que envía la web (el único canal que la web conoce), así que se
    acepta mientras no contradiga su teléfono.
    """
    matches, contradicts = _contact_relation(account, email, phone)
    if contradicts:
        return False
    return matches or bool(normalize_email(str(email or "")) and not account.get("email"))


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


def insert_consent(conn, account_id: str, data_consent: Any, gdpr_consent: Any) -> None:
    """Anota un consentimiento con su fecha y la versión del texto aceptado."""
    conn.execute(
        text("INSERT INTO user_consents (id, user_id, data_consent, gdpr_consent, consent_version, consent_ts) "
             "VALUES (:id, :u, :d, :g, :v, :t)"),
        {
            "id": str(uuid.uuid4()),
            "u": account_id,
            "d": int(bool(data_consent)),
            "g": int(bool(gdpr_consent)),
            "v": os.getenv("PRIVACY_VERSION") or "v1",
            # En producción la columna es DATETIME: sin zona ni «T».
            "t": _now().strftime("%Y-%m-%d %H:%M:%S"),
        },
    )


def create_or_link_account(engine, first_name: str, last_name: str, email: str,
                           authenticated_account_id: Optional[str] = None,
                           data_consent: bool = False, gdpr_consent: bool = False,
                           ) -> Tuple[Dict[str, Any], bool]:
    """Crea la cuenta por correo o continúa con la de la sesión.

    Al crearla anota, en la misma transacción, el consentimiento que
    exige el registro: no queda cuenta sin su constancia.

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
            if data_consent:
                insert_consent(conn, account_id, data_consent, gdpr_consent)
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


def close_sessions(engine, account_id: str) -> None:
    """Sube la versión de sesión: todos los tokens emitidos hasta ahora dejan de valer."""
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE accounts SET session_version = COALESCE(session_version, 0) + 1 WHERE id = :id"),
            {"id": account_id},
        )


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


def maybe_purge_old_codes(engine) -> None:
    """Limpieza ocasional: una de cada PURGE_ONE_IN llamadas."""
    if secrets.randbelow(max(1, PURGE_ONE_IN)) == 0:
        purge_old_codes(engine)


# Los límites se llevan en `login_codes`: cada petición es una fila y
# `channel` dice de qué tipo (código por correo, registro, recuperación).
# La fila se confirma ANTES de contar. Con la comprobación primero, dos
# peticiones simultáneas se colaban porque ninguna veía a la otra; así
# se ven entre sí. La que supera el límite borra su propia fila.
CHANNEL_REGISTER = "registro"
CHANNEL_RECOVERY = "recuperacion"
_HOUR = timedelta(hours=1)


def _insert_code_row(conn, row_id: str, contact_key: str, account_id: Optional[str],
                     channel: str, code_hash: Optional[str], now: datetime, ip: Optional[str]) -> None:
    """Fila nueva, marcada como usada: no sirve para entrar hasta que pasa los límites."""
    created = _iso(now)
    conn.execute(
        text("INSERT INTO login_codes (id, contact_key, account_id, channel, code_hash, "
             "expires_at, attempts, used_at, verified_at, created_at, ip) "
             "VALUES (:id, :ck, :acc, :ch, :hash, :exp, 0, :created, NULL, :created, :ip)"),
        {"id": row_id, "ck": contact_key, "acc": account_id, "ch": channel, "hash": code_hash,
         "exp": _iso(now + timedelta(minutes=CODE_TTL_MINUTES)), "created": created, "ip": ip},
    )


def _window_wait(conn, own_id: str, channel: str, filters: Dict[str, str],
                 limit: int, now: datetime) -> Optional[int]:
    """Segundos de espera si la última hora ya tiene `limit` filas, sin contar la propia.

    Ventana deslizante: la espera real es lo que le falta a la fila más
    antigua de la ventana para salir de ella.
    """
    where = " AND ".join(f"{column} = :{column}" for column in filters)
    row = conn.execute(
        text(f"SELECT COUNT(*), MIN(created_at) FROM login_codes WHERE {where} "
             "AND channel = :channel AND created_at >= :since AND id <> :own"),
        {**filters, "channel": channel, "since": _iso(now - _HOUR), "own": own_id},
    ).fetchone()
    if not row or (row[0] or 0) < limit:
        return None
    oldest = _parse_iso(row[1])
    if not oldest:
        return int(_HOUR.total_seconds())
    return max(1, int((oldest + _HOUR - now).total_seconds()))


def _delete_code_row(conn, row_id: str) -> None:
    conn.execute(text("DELETE FROM login_codes WHERE id = :id"), {"id": row_id})


def note_attempt(engine, channel: str, key: str, ip: str, limit: int) -> None:
    """Anota un intento y lanza RateLimitError si esa clave y esa IP ya
    han llegado al límite en la última hora."""
    now = _now()
    row_id = uuid.uuid4().hex
    with engine.begin() as conn:
        _insert_code_row(conn, row_id, key, None, channel, None, now, ip or "")
    with engine.begin() as conn:
        wait = _window_wait(conn, row_id, channel, {"contact_key": key, "ip": ip or ""}, limit, now)
        if wait is not None:
            _delete_code_row(conn, row_id)
    if wait is not None:
        raise RateLimitError(wait)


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
    code = generate_code()
    row_id = uuid.uuid4().hex
    with engine.begin() as conn:
        _insert_code_row(conn, row_id, stored_key, account_id, channel,
                         hash_code(stored_key, code), now, ip or None)
    with engine.begin() as conn:
        wait = None
        # Espera de reenvío: solo cuentan las peticiones anteriores a
        # esta, para que de dos simultáneas pase una y no ninguna. Un
        # código ya acertado no hace esperar: el correo llegó y la
        # persona lo demostró (los límites por hora siguen contando).
        last = conn.execute(
            text("SELECT created_at FROM login_codes WHERE contact_key = :ck AND id <> :own "
                 "AND verified_at IS NULL "
                 "AND (created_at < :created OR (created_at = :created AND id < :own)) "
                 "ORDER BY created_at DESC LIMIT 1"),
            {"ck": stored_key, "own": row_id, "created": _iso(now)},
        ).fetchone()
        last_dt = _parse_iso(last[0]) if last else None
        if last_dt and (now - last_dt).total_seconds() < RESEND_WAIT_SECONDS:
            wait = RESEND_WAIT_SECONDS - int((now - last_dt).total_seconds())
        if wait is None:
            wait = _window_wait(conn, row_id, channel, {"contact_key": stored_key}, MAX_CODES_PER_HOUR, now)
        if wait is None and ip:
            wait = _window_wait(conn, row_id, channel, {"ip": ip}, MAX_CODES_PER_IP_HOUR, now)
        if wait is not None:
            _delete_code_row(conn, row_id)
        else:
            conn.execute(text("UPDATE login_codes SET used_at = NULL WHERE id = :id"), {"id": row_id})
    if wait is not None:
        raise RateLimitError(wait)
    return code if account_id else None


def check_code(engine, contact_key: str, code: str) -> Optional[Dict[str, Any]]:
    """Comprueba un código. Devuelve su fila si es válido; None si no.

    Solo vale el último código sin usar del contacto. Cada intento se
    cuenta antes de comparar y en una sola sentencia, para que varias
    peticiones a la vez no se salten el límite. Además hay un tope
    diario de fallos por contacto: pedir códigos nuevos no da más
    intentos de adivinarlos.
    """
    with engine.connect() as conn:
        found = conn.execute(
            text("SELECT * FROM login_codes WHERE contact_key = :ck AND used_at IS NULL "
                 "ORDER BY created_at DESC LIMIT 1"),
            {"ck": contact_key},
        ).fetchone()
        # Fallos del día: intentos de todos sus códigos menos los que acertaron.
        failed = conn.execute(
            text("SELECT COALESCE(SUM(COALESCE(attempts, 0)), 0) - "
                 "COALESCE(SUM(CASE WHEN verified_at IS NULL THEN 0 ELSE 1 END), 0) "
                 "FROM login_codes WHERE contact_key = :ck AND created_at >= :since"),
            {"ck": contact_key, "since": _iso(_now() - timedelta(days=1))},
        ).scalar()
    if not found or int(failed or 0) >= MAX_FAILED_CODES_PER_DAY:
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
    """Marca el código como usado. False si otra petición ya lo usó.

    Con él se dan por usados los demás códigos del contacto: si no, al
    gastar el último volvería a valer el anterior mientras no caducara.
    """
    now = _iso(_now())
    with engine.begin() as conn:
        result = conn.execute(
            text("UPDATE login_codes SET used_at = :now, verified_at = :now "
                 "WHERE id = :id AND used_at IS NULL"),
            {"now": now, "id": code_id},
        )
        if not result.rowcount:
            return False
        contact_key = conn.execute(
            text("SELECT contact_key FROM login_codes WHERE id = :id"), {"id": code_id}
        ).scalar()
        conn.execute(
            text("UPDATE login_codes SET used_at = :now WHERE contact_key = :ck AND used_at IS NULL"),
            {"now": now, "ck": contact_key},
        )
    return True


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


def verify_recovery_code(engine, email: str, code: str, ip: str = "") -> Optional[Dict[str, Any]]:
    """Comprueba correo + código de recuperación. Devuelve la cuenta si es válido.

    Límite de 10 intentos por hora, contados antes de comparar y por
    correo e IP a la vez: quien falla a propósito desde otra conexión se
    bloquea a sí mismo y no deja a la dueña sin su código. El intento se
    anota exista o no la cuenta, con una huella del correo. Lanza
    RateLimitError al llegar al límite.
    """
    key = "rec:" + _anonymous_key(contact_key_for(email) or "")
    note_attempt(engine, CHANNEL_RECOVERY, key, ip, RECOVERY_MAX_ATTEMPTS_PER_HOUR)
    account = find_account_by_email(engine, email)
    if not account or not account.get("recovery_code_hash"):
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
        return {"progress": None, "cv": None, "report": None, "updated_at": None, "version": 0}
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
        "version": int(data.get("version") or 0),
    }


# Centinela para distinguir «no tocar» de «guardar nulo»: una clave
# ausente conserva lo guardado y una clave nula lo borra.
_UNSET = object()

_PROGRESS_COLUMNS = {"progress": "progress_json", "cv": "cv_json", "report": "report_json"}


class ProgressConflict(Exception):
    """Lo guardado ya no está en la versión de la que partía quien escribe."""

    def __init__(self, version: int):
        self.version = version


def save_progress(engine, account_id: str, progress=_UNSET, cv=_UNSET, report=_UNSET,
                  base_version: Optional[int] = None) -> Dict[str, Any]:
    """Guarda solo las partes indicadas, sin leer antes la fila.

    Cada escritura sube `version`. Con `base_version`, solo escribe si
    lo guardado sigue en esa versión (una fila que no existe está en la
    0): la comprobación va en el propio UPDATE, así que dos dispositivos
    no se pisan. Si no coincide lanza ProgressConflict con la versión
    actual. Devuelve la versión y la fecha nuevas.
    """
    given = {"progress": progress, "cv": cv, "report": report}
    values = {
        _PROGRESS_COLUMNS[key]: (json.dumps(value, allow_nan=False) if value is not None else None)
        for key, value in given.items() if value is not _UNSET
    }
    now = _iso(_now())
    params = {**values, "id": account_id, "now": now}
    guard = ""
    if base_version is not None:
        guard = " AND COALESCE(version, 0) = :base"
        params["base"] = int(base_version)
    assignments = "".join(f"{column} = :{column}, " for column in values)
    update = text(
        f"UPDATE account_progress SET {assignments}updated_at = :now, "
        f"version = COALESCE(version, 0) + 1 WHERE account_id = :id{guard}"
    )
    current = text("SELECT version FROM account_progress WHERE account_id = :id")

    def _update() -> Optional[int]:
        """Versión nueva si se escribió; None si la fila aún no existe."""
        with engine.begin() as conn:
            written = conn.execute(update, params).rowcount
            row = conn.execute(current, {"id": account_id}).fetchone()
        if written:
            return int(row[0] or 0)
        if row is not None:
            raise ProgressConflict(int(row[0] or 0))
        return None

    version = _update()
    if version is None:
        if base_version:
            raise ProgressConflict(0)
        columns = "".join(f", {column}" for column in values)
        placeholders = "".join(f", :{column}" for column in values)
        try:
            with engine.begin() as conn:
                conn.execute(
                    text(f"INSERT INTO account_progress (account_id, updated_at, version{columns}) "
                         f"VALUES (:id, :now, 1{placeholders})"),
                    {key: value for key, value in params.items() if key != "base"},
                )
            version = 1
        except IntegrityError:
            # Otra petición ha creado la fila a la vez.
            version = _update()
            if version is None:
                raise
    return {"version": version, "updated_at": now}


def delete_account_data(engine, account_id: str) -> None:
    """Borra progreso, CV, informes, consentimientos, valoraciones, nombre y códigos.

    Todo en una transacción: o se borra todo o no se borra nada, y
    quien llama se entera del fallo. De la cuenta solo queda el correo,
    para poder volver a entrar. Las sesiones abiertas se cierran, de
    modo que un guardado tardío desde otra pestaña no recrea lo borrado.
    """
    with engine.begin() as conn:
        for table, column in (
            ("employability_reports", "user_id"), ("user_consents", "user_id"),
            ("feedback_ia", "user_id"), ("users", "id"),
            ("account_progress", "account_id"), ("login_codes", "account_id"),
        ):
            conn.execute(text(f"DELETE FROM {table} WHERE {column} = :id"), {"id": account_id})
        conn.execute(
            text("UPDATE accounts SET deleted_token_hash = NULL, data_deleted_at = :now, "
                 "session_version = COALESCE(session_version, 0) + 1, "
                 "first_name = NULL, last_name = NULL, phone = NULL, "
                 "whatsapp_verified_at = NULL, "
                 "recovery_code_hash = NULL, recovery_created_at = NULL, "
                 "recovery_attempts = 0, recovery_attempt_window = NULL WHERE id = :id"),
            {"now": _iso(_now()), "id": account_id},
        )


def predates_data_deletion(account: Dict[str, Any], issued_at: Any) -> bool:
    """¿Una sesión emitida en ese instante (segundos Unix) es anterior al borrado de datos?"""
    deleted = _parse_iso((account or {}).get("data_deleted_at"))
    try:
        return bool(deleted) and int(issued_at) <= deleted.timestamp()
    except (TypeError, ValueError):
        return False


# ---------------------------------------------------------------------------
# Conservación: dos años sin actividad y la cuenta se borra
# ---------------------------------------------------------------------------

RETENTION = timedelta(days=730)
# Cuentas por pasada: la limpieza va dentro de una petición y no debe alargarla.
_RETENTION_BATCH = 25
_RETENTION_EVERY = 24 * 60 * 60
_next_retention = 0.0


def touch_account(engine, account_id: str) -> None:
    """Anota que la persona ha entrado. Lo que guarda ya lleva su propia fecha."""
    with engine.begin() as conn:
        conn.execute(text("UPDATE accounts SET last_seen_at = :now WHERE id = :id"),
                     {"now": _iso(_now()), "id": account_id})


def purge_inactive_accounts(engine, now: Optional[datetime] = None) -> int:
    """Borra las cuentas sin ninguna actividad en RETENTION, con todos sus datos.

    La última actividad es la fecha más reciente entre el alta, la entrada,
    la verificación del correo, el código de recuperación, el borrado de
    datos y el último guardado. Sin ninguna fecha legible no se borra.
    """
    limit = (now or _now()) - RETENTION
    cutoff = _iso(limit)
    with engine.connect() as conn:
        rows = conn.execute(text(
            "SELECT a.id, a.email, a.created_at, a.last_seen_at, a.email_verified_at, "
            "a.recovery_created_at, a.data_deleted_at, p.updated_at "
            "FROM accounts a LEFT JOIN account_progress p ON p.account_id = a.id "
            "WHERE a.created_at < :cutoff "
            "AND (a.last_seen_at IS NULL OR a.last_seen_at < :cutoff) "
            "AND (p.updated_at IS NULL OR p.updated_at < :cutoff) "
            f"ORDER BY a.created_at LIMIT {_RETENTION_BATCH * 4}"
        ), {"cutoff": cutoff}).mappings().all()

    removed = 0
    for row in rows:
        dates = [_parse_iso(row[key]) for key in (
            "created_at", "last_seen_at", "email_verified_at",
            "recovery_created_at", "data_deleted_at", "updated_at")]
        dates = [date for date in dates if date]
        if not dates or max(dates) >= limit:
            continue
        with engine.begin() as conn:
            for table, column in (
                ("employability_reports", "user_id"), ("user_consents", "user_id"),
                ("feedback_ia", "user_id"), ("users", "id"),
                ("account_progress", "account_id"), ("login_codes", "account_id"),
                ("accounts", "id"),
            ):
                conn.execute(text(f"DELETE FROM {table} WHERE {column} = :id"), {"id": row["id"]})
        removed += 1
        if removed >= _RETENTION_BATCH:
            break

    # Filas antiguas que no cuelgan de ninguna cuenta (versiones anteriores).
    old = limit.strftime("%Y-%m-%d %H:%M:%S")
    with engine.begin() as conn:
        for table, column in (("employability_reports", "user_id"),
                              ("user_consents", "user_id"), ("users", "id")):
            conn.execute(text(
                f"DELETE FROM {table} WHERE created_at < :old "
                f"AND {column} NOT IN (SELECT id FROM accounts)"), {"old": old})
    return removed


def maybe_purge_inactive_accounts(engine) -> None:
    """Como mucho una pasada al día por instancia. Nunca interrumpe la petición."""
    global _next_retention
    if time.monotonic() < _next_retention:
        return
    _next_retention = time.monotonic() + _RETENTION_EVERY
    try:
        removed = purge_inactive_accounts(engine)
        if removed:
            logger.info("Cuentas borradas por 2 años sin actividad: %s", removed)
    except Exception as exc:
        logger.warning("No se pudo aplicar la conservación de datos: %s", type(exc).__name__)
