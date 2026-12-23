# backend/auth_login.py
"""
Acceso sin contraseña, cuenta y progreso.

Canal único: correo, con un código de 6 dígitos enviado por SMTP. El
correo solo se usa para enviar ese código. Alternativa: el código de
recuperación personal que guarda la persona. El código de acceso nunca
va en la respuesta (salvo APP_ENV=development, para pruebas locales).

La petición de código responde siempre igual, exista o no la cuenta.
"""
import json
import logging
import os
import re
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid, parseaddr
from typing import Any, Dict

from fastapi import APIRouter, Depends, Request

try:
    from backend.auth import account_token, get_current_account
    from backend import accounts as acc
    from backend.errors import ApiError, INVALID_BODY, UNAVAILABLE, field_errors
except ImportError:  # pragma: no cover
    from auth import account_token, get_current_account
    import accounts as acc
    from errors import ApiError, INVALID_BODY, UNAVAILABLE, field_errors

logger = logging.getLogger(__name__)
router = APIRouter()

GENERIC_SENT = "Si existe una cuenta con ese contacto, te hemos enviado un código de acceso."
GENERIC_CODE_ERROR = "El código no es válido o ha caducado. Pide uno nuevo e inténtalo otra vez."
RECOVERY_CODE_ERROR = (
    "El código de recuperación no es válido. Revisa que lo has escrito bien "
    "o pide un código por correo."
)
WHATSAPP_RETIRED = (
    "Ya no usamos WhatsApp para acceder ni confirmar tu cuenta. "
    "Entra con tu correo o con tu código de recuperación; si tu "
    "cuenta se creó solo con WhatsApp, escríbenos a "
    "hola@teamworkz.co y te ayudamos a pasarla a correo sin perder "
    "tu evaluación."
)
NOT_YOUR_DATA = "Los datos no pertenecen a esta cuenta."

MAX_PROGRESS_BYTES = 1_000_000


def _engine_or_503():
    engine = acc.get_engine()
    if engine is None:
        raise ApiError(503, UNAVAILABLE)
    return engine


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    return request.client.host if request.client else ""


async def json_object(request: Request) -> Dict[str, Any]:
    """Cuerpo JSON como objeto. Cualquier otra cosa es un 400, nunca un 500."""
    try:
        body = await request.json()
    except Exception:
        raise ApiError(400, INVALID_BODY)
    if not isinstance(body, dict):
        raise ApiError(400, INVALID_BODY)
    return body


def _bearer_token(request: Request) -> str:
    auth_header = request.headers.get("authorization", "")
    return auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else ""


# ---------------------------------------------------------------------------
# Correo (SMTP)
# ---------------------------------------------------------------------------

def smtp_configured() -> bool:
    return bool(os.getenv("SMTP_SERVER") and os.getenv("EMAIL_USER") and os.getenv("EMAIL_PASSWORD"))


def build_login_code_email(to_email: str, code: str) -> EmailMessage:
    """Mensaje con el código. Remitente: EMAIL_FROM o, si falta, EMAIL_USER."""
    sender = (os.getenv("EMAIL_FROM") or os.getenv("EMAIL_USER") or "").strip()
    address = parseaddr(sender)[1] or sender
    msg = EmailMessage()
    msg["Subject"] = "Tu código de acceso a EvalúaTE"
    msg["From"] = formataddr(("EvalúaTE · Teamworkz", address))
    msg["To"] = to_email
    msg["Date"] = formatdate(localtime=False)
    domain = address.rsplit("@", 1)[1] if "@" in address else None
    msg["Message-ID"] = make_msgid(domain=domain)
    msg.set_content(
        "Hola,\n\n"
        f"Tu código de acceso a EvalúaTE es: {code}\n\n"
        "El código caduca en 10 minutos. Si no has pedido este acceso, "
        "ignora este mensaje: nadie podrá entrar en tu cuenta sin el código.\n\n"
        "Teamworkz · EvalúaTE\n"
    )
    msg.add_alternative(
        '<div lang="es">'
        "<p>Hola,</p>"
        f"<p>Tu código de acceso a EvalúaTE es: <strong>{code}</strong></p>"
        "<p>El código caduca en 10 minutos. Si no has pedido este acceso, "
        "ignora este mensaje: nadie podrá entrar en tu cuenta sin el código.</p>"
        "<p>Teamworkz · EvalúaTE</p>"
        "</div>",
        subtype="html",
    )
    return msg


def send_login_code_email(to_email: str, code: str) -> None:
    """Envía el código por SMTP: SSL directo en el puerto 465 y STARTTLS en el resto."""
    server = os.getenv("SMTP_SERVER", "")
    try:
        port = int(os.getenv("SMTP_PORT") or 587)
    except ValueError:
        port = 587
    msg = build_login_code_email(to_email, code)
    context = ssl.create_default_context()
    if port == 465:
        smtp = smtplib.SMTP_SSL(server, port, timeout=20, context=context)
    else:
        smtp = smtplib.SMTP(server, port, timeout=20)
    with smtp:
        if port != 465:
            smtp.starttls(context=context)
        smtp.login(os.getenv("EMAIL_USER", ""), os.getenv("EMAIL_PASSWORD", ""))
        smtp.send_message(msg)


def _rate_limit_message(retry_after: int) -> str:
    """Mensaje con el tiempo real de espera (minutos a partir de 60 s)."""
    if retry_after < 60:
        noun = "segundo" if retry_after == 1 else "segundos"
        return f"Espera {retry_after} {noun} antes de pedir otro código."
    minutes = -(-retry_after // 60)
    noun = "minuto" if minutes == 1 else "minutos"
    return f"Espera {minutes} {noun} antes de pedir otro código."


# ---------------------------------------------------------------------------
# Solicitar y verificar código
# ---------------------------------------------------------------------------

@router.post("/api/auth/request-code")
async def request_code(request: Request):
    engine = _engine_or_503()
    body = await json_object(request)
    email = str(body.get("email") or "")
    errors = acc.validate_login_contact(email, str(body.get("whatsapp") or ""))
    if errors:
        raise field_errors(422, errors)
    if not smtp_configured() and not acc.is_development():
        raise ApiError(503, UNAVAILABLE)
    try:
        acc.purge_old_codes(engine)
    except Exception as exc:
        logger.warning("No se pudieron purgar los códigos antiguos: %s", type(exc).__name__)
    account = acc.find_account_by_email(engine, email)
    try:
        # La espera y los límites son los mismos con cuenta o sin ella.
        code = acc.create_login_code(
            engine, account["id"] if account else None,
            acc.contact_key_for(email), "email", _client_ip(request),
        )
    except acc.RateLimitError as rl:
        raise field_errors(429, {"contact": _rate_limit_message(rl.retry_after)})
    response: Dict[str, Any] = {"status": "ok", "message": GENERIC_SENT, "method": "email"}
    if account and code:
        if smtp_configured():
            try:
                send_login_code_email(account["email"], code)
            except Exception as exc:
                # Misma respuesta que sin cuenta; el fallo queda en el registro.
                logger.error("Fallo al enviar el código por correo: %s", type(exc).__name__)
        if acc.is_development():
            response["dev_code"] = code
    return response


@router.post("/api/auth/verify-code")
async def verify_code(request: Request):
    engine = _engine_or_503()
    body = await json_object(request)
    email = str(body.get("email") or "")
    code = re.sub(r"[\s-]", "", str(body.get("code") or ""))
    errors = acc.validate_login_contact(email, str(body.get("whatsapp") or ""))
    if not re.fullmatch(r"\d{6}", code):
        errors["code"] = "Escribe el código de 6 dígitos que te hemos enviado."
    if errors:
        raise field_errors(422, errors)

    invalid = field_errors(401, {"code": GENERIC_CODE_ERROR})
    row = acc.check_code(engine, acc.contact_key_for(email), code)
    if not row or not row.get("account_id") or not acc.consume_code(engine, row["id"]):
        raise invalid
    account = acc.find_account_by_id(engine, row["account_id"])
    if not account:
        raise invalid
    # Primera vez que alguien prueba que el correo es suyo: se cierran
    # las sesiones anteriores y se rota el código de recuperación. El
    # registro entrega sesión y código sin probar el correo, así que
    # hasta aquí podían estar en manos de quien registró un correo ajeno.
    new_recovery_code = None
    if acc.mark_email_verified(engine, account["id"]):
        new_recovery_code = acc.issue_recovery_code(engine, account["id"])
        account = acc.find_account_by_id(engine, account["id"]) or account
    response: Dict[str, Any] = {
        "access_token": account_token(account),
        "token_type": "bearer",
        "account": acc.public_account(account),
    }
    if new_recovery_code:
        response["recovery_code"] = new_recovery_code
    return response


@router.api_route("/api/auth/whatsapp-{rest:path}", methods=["GET", "POST"], include_in_schema=False)
async def whatsapp_retired(rest: str):
    """WhatsApp se retiró como canal: cualquier ruta antigua responde 410."""
    raise field_errors(410, {"contact": WHATSAPP_RETIRED})


# ---------------------------------------------------------------------------
# Código de recuperación
# ---------------------------------------------------------------------------

@router.post("/api/auth/recovery-code")
async def recovery_code(account: Dict[str, Any] = Depends(get_current_account)):
    """Crea o regenera el código de recuperación. Solo se muestra esta vez."""
    return {"recovery_code": acc.issue_recovery_code(_engine_or_503(), account["id"])}


@router.post("/api/auth/recovery-login")
async def recovery_login(request: Request):
    """Acceso con correo y código de recuperación. Al entrar, el código se rota."""
    engine = _engine_or_503()
    body = await json_object(request)
    email = str(body.get("email") or "")
    code = str(body.get("recovery_code") or body.get("recoveryCode") or "")
    errors = acc.validate_login_contact(email)
    if not code.strip():
        errors["recovery_code"] = "Escribe tu código de recuperación."
    if errors:
        raise field_errors(422, errors)
    account = acc.verify_recovery_code(engine, email, code)
    if not account:
        raise field_errors(401, {"recovery_code": RECOVERY_CODE_ERROR})
    new_code = acc.issue_recovery_code(engine, account["id"])
    account = acc.find_account_by_id(engine, account["id"]) or account
    return {
        "access_token": account_token(account),
        "token_type": "bearer",
        "account": acc.public_account(account),
        "recovery_code": new_code,
    }


# ---------------------------------------------------------------------------
# Cuenta y progreso
# ---------------------------------------------------------------------------

@router.get("/api/auth/me")
async def me(account: Dict[str, Any] = Depends(get_current_account)):
    return {"account": acc.public_account(account)}


@router.get("/api/progress")
async def get_progress(account: Dict[str, Any] = Depends(get_current_account)):
    return acc.get_progress(_engine_or_503(), account["id"])


def _meaningful(value: Any) -> bool:
    return len(value) > 0 if isinstance(value, (dict, list)) else bool(value)


def _has_evaluation_data(updates: Dict[str, Any]) -> bool:
    """¿El guardado trae datos de persona, actividades, CV o informe?"""
    progress = updates.get("progress") or {}
    personal = progress.get("personal")
    game = progress.get("game")
    if isinstance(personal, dict) and (
        any(str(personal.get(k) or "").strip()
            for k in ("firstName", "lastName", "email", "whatsapp", "contactKey"))
        or any(_meaningful(personal.get(k)) for k in ("jobPreferences", "softSkills", "logs"))
    ):
        return True
    if _meaningful(progress.get("completedGames")):
        return True
    if isinstance(game, dict) and (
        any(_meaningful(game.get(k)) for k in ("completedGames", "gameLogs", "softSkills"))
        or game.get("currentGameId")
    ):
        return True
    cv = updates.get("cv") or {}
    return bool(cv.get("cvFile") or cv.get("cvAnalysis") or _meaningful(updates.get("report")))


@router.put("/api/progress")
async def put_progress(request: Request, account: Dict[str, Any] = Depends(get_current_account)):
    engine = _engine_or_503()
    # El token que borró los datos ya no puede guardar: un guardado
    # tardío (otra pestaña, envío retrasado) recrearía lo borrado.
    if acc.is_deleted_token(account, _bearer_token(request)):
        raise field_errors(409, {"progress": "Esta sesión ya no puede guardar datos tras el borrado. Accede de nuevo con tu código."})
    raw = await request.body()
    if len(raw) > MAX_PROGRESS_BYTES:
        raise ApiError(413, "Los datos superan el tamaño máximo permitido.")
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        raise ApiError(400, INVALID_BODY)
    if not isinstance(body, dict):
        raise ApiError(400, INVALID_BODY)
    updates: Dict[str, Any] = {}
    for key in ("progress", "cv", "report"):
        if key in body:
            if body[key] is not None and not isinstance(body[key], dict):
                raise field_errors(422, {key: "Formato de datos no válido."})
            updates[key] = body[key]
    # Ningún dato de evaluación se guarda sin identidad probada: el
    # guardado debe traer personal.sessionId igual a la cuenta y un
    # contacto que coincida con ella sin contradecirla. Así los datos
    # de otra persona en el mismo dispositivo no acaban en esta cuenta.
    if _has_evaluation_data(updates):
        personal = (updates.get("progress") or {}).get("personal")
        if not isinstance(personal, dict) or personal.get("sessionId") != account["id"]:
            raise field_errors(422, {"progress": NOT_YOUR_DATA})
        email = str(personal.get("email") or "")
        phone = str(personal.get("whatsapp") or "")
        if not email.strip() and not phone.strip():
            contact_key = str(personal.get("contactKey") or "")
            if contact_key.startswith("email:"):
                email = contact_key[len("email:"):]
            elif contact_key.startswith("whatsapp:"):
                phone = contact_key[len("whatsapp:"):]
        if not acc.contact_belongs(account, email, phone):
            raise field_errors(422, {"progress": NOT_YOUR_DATA})
    # Solo se guardan las claves presentes: una clave nula borra lo
    # guardado y una clave ausente no lo toca.
    acc.save_progress(engine, account["id"], **updates)
    return {"status": "guardado"}


@router.delete("/api/account/data")
async def delete_account_data(request: Request, account: Dict[str, Any] = Depends(get_current_account)):
    """Borra progreso, CV e informe de la cuenta. La cuenta queda vacía."""
    acc.delete_account_data(_engine_or_503(), account["id"], deleted_token=_bearer_token(request))
    return {"status": "datos_borrados"}
