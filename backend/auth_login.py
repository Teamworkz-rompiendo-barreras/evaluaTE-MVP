# backend/auth_login.py
"""
EV-15: login sin contraseña por código de 6 dígitos.

Canales:
- Correo: código enviado por SMTP (STARTTLS). Sin SMTP configurado,
  503 honesto; el código nunca se devuelve en la respuesta (salvo
  APP_ENV=development, para pruebas locales).
- WhatsApp: enlace wa.me con el código prellenado. La verificación se
  completa cuando el mensaje llega desde ese número, vía webhook de
  WhatsApp Cloud API o confirmación manual del equipo (X-Admin-Token).

Anti-enumeración: request-code responde siempre igual exista o no la
cuenta.
"""
import hmac
import logging
import os
import re
import smtplib
import ssl
from datetime import timedelta
from email.message import EmailMessage
from typing import Any, Dict
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import PlainTextResponse

try:
    from backend.auth import create_access_token, get_current_user
    from backend import accounts as acc
except ImportError:  # pragma: no cover
    from auth import create_access_token, get_current_user
    import accounts as acc

logger = logging.getLogger(__name__)
router = APIRouter()

GENERIC_SENT = "Si existe una cuenta con ese contacto, te hemos enviado un código de acceso."
UNAVAILABLE = "El acceso no está disponible temporalmente. Inténtalo de nuevo más tarde."
GENERIC_CODE_ERROR = "El código no es válido o ha caducado. Pide uno nuevo e inténtalo otra vez."

MAX_PROGRESS_BYTES = 1_000_000


def _engine_or_503():
    engine = acc.get_engine()
    if engine is None:
        raise HTTPException(status_code=503, detail=UNAVAILABLE)
    return engine


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else ""


async def _json_body(request: Request) -> Dict[str, Any]:
    try:
        body = await request.json()
        return body if isinstance(body, dict) else {}
    except Exception:
        return {}


def _account_token(account_id: str) -> str:
    return create_access_token(
        data={"sub": account_id, "type": "account"},
        expires_delta=timedelta(days=acc.ACCOUNT_TOKEN_DAYS),
    )


def _require_account(user_id: str = Depends(get_current_user)) -> str:
    if not user_id.startswith("acc_"):
        raise HTTPException(status_code=401, detail="Sesión no válida. Accede con tu código.")
    return user_id


def _bearer_token(request: Request) -> str:
    auth_header = request.headers.get("authorization", "")
    return auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else ""


# ---------------------------------------------------------------------------
# Correo (SMTP)
# ---------------------------------------------------------------------------

def smtp_configured() -> bool:
    return bool(os.getenv("SMTP_SERVER") and os.getenv("EMAIL_USER") and os.getenv("EMAIL_PASSWORD"))


def send_login_code_email(to_email: str, code: str) -> None:
    """Envía el código por SMTP con STARTTLS. Los tests lo mockean."""
    server = os.getenv("SMTP_SERVER", "")
    port = int(os.getenv("SMTP_PORT", "587"))
    user = os.getenv("EMAIL_USER", "")
    password = os.getenv("EMAIL_PASSWORD", "")
    msg = EmailMessage()
    msg["Subject"] = "Tu código de acceso a EvaluaTE"
    msg["From"] = user
    msg["To"] = to_email
    msg.set_content(
        "Hola,\n\n"
        f"Tu código de acceso a EvaluaTE es: {code}\n\n"
        "El código caduca en 10 minutos. Si no has pedido este acceso, "
        "ignora este mensaje: nadie podrá entrar en tu cuenta sin el código.\n\n"
        "Teamworkz · EvaluaTE\n"
    )
    msg.add_alternative(
        "<p>Hola,</p>"
        f"<p>Tu código de acceso a EvaluaTE es: <strong>{code}</strong></p>"
        "<p>El código caduca en 10 minutos. Si no has pedido este acceso, "
        "ignora este mensaje: nadie podrá entrar en tu cuenta sin el código.</p>"
        "<p>Teamworkz · EvaluaTE</p>",
        subtype="html",
    )
    context = ssl.create_default_context()
    with smtplib.SMTP(server, port, timeout=20) as smtp:
        smtp.starttls(context=context)
        smtp.login(user, password)
        smtp.send_message(msg)


def _rate_limit_message(retry_after: int) -> str:
    """EV-27: mensaje con el tiempo real de espera (minutos si >= 60 s)."""
    if retry_after < 60:
        noun = "segundo" if retry_after == 1 else "segundos"
        return f"Espera {retry_after} {noun} antes de pedir otro código."
    minutes = -(-retry_after // 60)
    noun = "minuto" if minutes == 1 else "minutos"
    return f"Espera {minutes} {noun} antes de pedir otro código."


def _teamworkz_whatsapp() -> str:
    raw = os.getenv("WHATSAPP_TEAMWORKZ_NUMBER", "") or os.getenv("VITE_TEAMWORKZ_WHATSAPP", "")
    return re.sub(r"\D", "", raw)


# ---------------------------------------------------------------------------
# Solicitar y verificar código
# ---------------------------------------------------------------------------

@router.post("/api/auth/request-code")
async def request_code(request: Request):
    engine = _engine_or_503()
    body = await _json_body(request)
    email = str(body.get("email", ""))
    whatsapp = str(body.get("whatsapp", ""))
    errors = acc.validate_login_contact(email, whatsapp)
    if errors:
        raise HTTPException(status_code=422, detail={"errors": errors})

    channel = "email" if acc.normalize_email(email) else "whatsapp"
    contact_key = acc.contact_key_for(email, whatsapp)

    if channel == "email" and not smtp_configured() and not acc.is_development():
        raise HTTPException(status_code=503, detail=UNAVAILABLE)
    if channel == "whatsapp" and not _teamworkz_whatsapp():
        raise HTTPException(status_code=503, detail=UNAVAILABLE)

    account = acc.find_account_by_contact(engine, email, whatsapp)
    response: Dict[str, Any] = {"status": "ok", "message": GENERIC_SENT, "method": channel}

    if channel == "whatsapp":
        # Anti-enumeración: el enlace se devuelve siempre; el código solo
        # se guarda (y puede verificarse) si la cuenta existe.
        code = acc.generate_code()
        if account:
            try:
                code = acc.create_login_code(engine, account["id"], contact_key, channel, _client_ip(request))
            except acc.RateLimitError as rl:
                raise HTTPException(
                    status_code=429,
                    detail={"errors": {"contact": _rate_limit_message(rl.retry_after)}},
                )
        text = quote(f"Mi código EvaluaTE es {code}")
        response["wa_link"] = f"https://wa.me/{_teamworkz_whatsapp()}?text={text}"
        return response

    # Correo
    if account:
        try:
            code = acc.create_login_code(engine, account["id"], contact_key, channel, _client_ip(request))
        except acc.RateLimitError as rl:
            raise HTTPException(
                status_code=429,
                detail={"errors": {"contact": _rate_limit_message(rl.retry_after)}},
            )
        if smtp_configured():
            try:
                send_login_code_email(account["email"], code)
            except Exception as exc:
                logger.error("Fallo enviando código por correo: %s", exc)
                raise HTTPException(status_code=503, detail=UNAVAILABLE)
        if acc.is_development():
            # Solo desarrollo local: permite probar el flujo sin SMTP real.
            response["dev_code"] = code
    return response


@router.post("/api/auth/verify-code")
async def verify_code(request: Request):
    engine = _engine_or_503()
    body = await _json_body(request)
    email = str(body.get("email", ""))
    whatsapp = str(body.get("whatsapp", ""))
    code = str(body.get("code", "")).strip()
    errors = acc.validate_login_contact(email, whatsapp)
    if not re.fullmatch(r"\d{6}", code):
        errors["code"] = "Escribe el código de 6 dígitos que te hemos enviado."
    if errors:
        raise HTTPException(status_code=422, detail={"errors": errors})

    contact_key = acc.contact_key_for(email, whatsapp)
    row = acc.check_code(engine, contact_key, code)
    if not row:
        raise HTTPException(status_code=401, detail={"errors": {"code": GENERIC_CODE_ERROR}})
    acc.consume_code(engine, row["id"])
    account = acc.find_account_by_id(engine, row["account_id"])
    if not account:
        raise HTTPException(status_code=401, detail={"errors": {"code": GENERIC_CODE_ERROR}})
    return {
        "access_token": _account_token(account["id"]),
        "token_type": "bearer",
        "account": acc.public_account(account),
    }


# ---------------------------------------------------------------------------
# WhatsApp: webhook, confirmación manual y estado
# ---------------------------------------------------------------------------

@router.get("/api/auth/whatsapp-webhook")
async def whatsapp_webhook_verify(request: Request):
    params = request.query_params
    verify_token = os.getenv("WHATSAPP_VERIFY_TOKEN", "")
    if (
        params.get("hub.mode") == "subscribe"
        and verify_token
        and params.get("hub.verify_token") == verify_token
    ):
        return PlainTextResponse(params.get("hub.challenge", ""))
    raise HTTPException(status_code=403, detail="Verificación no válida.")


def _extract_whatsapp_code(body_text: str):
    """Código pendiente dentro de un texto: acceso (6 dígitos) o
    registro («EV-XXXXXX», EV-26).

    La confirmación del equipo envía el código tal cual como cuerpo;
    el webhook recibe el mensaje completo de WhatsApp. El patrón con
    guion va antes que el de dígitos y el de «EV» sin guion exige
    mayúsculas, para no confundir la palabra «EvaluaTE» del propio
    mensaje con un código.
    """
    text = (body_text or "").strip()
    normalized = acc.normalize_code(text)
    if re.fullmatch(r"(?:\d{6}|EV-[A-Z0-9]{6})", normalized):
        return normalized
    match = re.search(r"\bEV-([A-Za-z0-9]{6})\b", text)
    if match:
        return f"EV-{match.group(1).upper()}"
    match = re.search(r"\bEV([A-Z0-9]{6})\b", text)
    if match:
        return f"EV-{match.group(1)}"
    match = re.search(r"\b(\d{6})\b", text)
    if match:
        return match.group(1)
    return None


def _verify_whatsapp_message(engine, phone_digits: str, body_text: str) -> bool:
    code = _extract_whatsapp_code(body_text)
    if not code:
        return False
    contact_key = f"whatsapp:+{phone_digits}"
    row = acc.check_code(engine, contact_key, code)
    if not row:
        return False
    acc.mark_verified(engine, row["id"])
    return True


@router.post("/api/auth/whatsapp-webhook")
async def whatsapp_webhook(request: Request):
    engine = _engine_or_503()
    payload = await _json_body(request)
    try:
        for entry in payload.get("entry", []):
            for change in entry.get("changes", []):
                value = change.get("value", {})
                for message in value.get("messages", []):
                    sender = re.sub(r"\D", "", str(message.get("from", "")))
                    text_body = (message.get("text") or {}).get("body", "")
                    if sender and text_body:
                        _verify_whatsapp_message(engine, sender, text_body)
    except Exception as exc:  # el webhook siempre responde 200 a Meta
        logger.warning("Webhook WhatsApp con payload inesperado: %s", exc)
    return {"status": "ok"}


@router.post("/api/auth/whatsapp-confirm")
async def whatsapp_confirm(request: Request):
    """Confirmación manual del equipo (MVP sin Cloud API automática).

    Verifica el código pendiente de ese número, sea de acceso
    (6 dígitos) o de registro («EV-XXXXXX», EV-26).
    """
    engine = _engine_or_503()
    admin_token = os.getenv("ADMIN_TOKEN", "")
    if not admin_token or not hmac.compare_digest(request.headers.get("x-admin-token", ""), admin_token):
        raise HTTPException(status_code=403, detail="No autorizado.")
    body = await _json_body(request)
    phone = acc.normalize_phone(str(body.get("whatsapp", "")))
    code = str(body.get("code", "")).strip()
    digits = re.sub(r"\D", "", phone)
    if not digits or not _verify_whatsapp_message(engine, digits, code):
        raise HTTPException(status_code=401, detail={"errors": {"code": GENERIC_CODE_ERROR}})
    return {"status": "verificado"}


@router.post("/api/auth/whatsapp-registration-code")
async def whatsapp_registration_code(request: Request, account_id: str = Depends(_require_account)):
    """EV-26: código de registro «EV-XXXXXX» para confirmar el WhatsApp.

    Antes el código de registro nacía en el navegador y el servidor no
    podía verificarlo; ahora lo emite el servidor para la cuenta con
    sesión y se confirma por el mismo camino que el código de acceso
    (webhook o página del equipo), con la misma caducidad e intentos.
    """
    engine = _engine_or_503()
    if not _teamworkz_whatsapp():
        raise HTTPException(status_code=503, detail=UNAVAILABLE)
    account = acc.find_account_by_id(engine, account_id)
    if not account or not account.get("phone"):
        raise HTTPException(
            status_code=422,
            detail={"errors": {"whatsapp": "Tu cuenta no tiene un WhatsApp registrado."}},
        )
    contact_key = acc.contact_key_for("", account["phone"])
    try:
        code = acc.create_registration_code(engine, account_id, contact_key, "whatsapp", _client_ip(request))
    except acc.RateLimitError as rl:
        raise HTTPException(
            status_code=429,
            detail={"errors": {"contact": _rate_limit_message(rl.retry_after)}},
        )
    return {"code": code, "whatsapp": account["phone"]}


@router.post("/api/auth/whatsapp-status")
async def whatsapp_status(request: Request):
    """Canje del acceso por WhatsApp (EV-31: solo códigos de acceso).

    Un código de registro verificado confirma el número (marca
    persistente en la cuenta) pero no emite sesión: la sesión ya
    existe cuando se pide el EV- y su estado se consulta con
    GET /api/auth/whatsapp-verification.
    """
    engine = _engine_or_503()
    body = await _json_body(request)
    whatsapp = str(body.get("whatsapp", ""))
    errors = acc.validate_login_contact("", whatsapp)
    if errors:
        raise HTTPException(status_code=422, detail={"errors": errors})
    contact_key = acc.contact_key_for("", whatsapp)
    row = acc.find_verified_code(engine, contact_key, acc.PURPOSE_LOGIN)
    if row:
        acc.consume_code(engine, row["id"])
        account = acc.find_account_by_id(engine, row["account_id"])
        if not account:
            return {"verified": False}
        return {
            "verified": True,
            "access_token": _account_token(account["id"]),
            "token_type": "bearer",
            "account": acc.public_account(account),
        }
    registration = acc.find_verified_code(engine, contact_key, acc.PURPOSE_REGISTRATION)
    if registration:
        acc.consume_code(engine, registration["id"])
        account = acc.find_account_by_id(engine, registration["account_id"])
        if account:
            return {"verified": True, "account": acc.public_account(account)}
    return {"verified": False}


@router.get("/api/auth/whatsapp-verification")
async def whatsapp_verification(account_id: str = Depends(_require_account)):
    """EV-31: ¿consta confirmado el WhatsApp de la cuenta con sesión?

    Lee la marca persistente de la cuenta: no emite token, no
    consume códigos y no depende de que el código siga vigente.
    """
    engine = _engine_or_503()
    account = acc.find_account_by_id(engine, account_id)
    if not account:
        raise HTTPException(status_code=401, detail="Sesión no válida. Accede con tu código.")
    verified_at = account.get("whatsapp_verified_at") if account.get("phone") else None
    return {
        "verified": bool(verified_at),
        "whatsapp": account.get("phone"),
        "verified_at": verified_at,
    }


# ---------------------------------------------------------------------------
# Cuenta y progreso
# ---------------------------------------------------------------------------

@router.get("/api/auth/me")
async def me(account_id: str = Depends(_require_account)):
    engine = _engine_or_503()
    account = acc.find_account_by_id(engine, account_id)
    if not account:
        raise HTTPException(status_code=401, detail="Sesión no válida. Accede con tu código.")
    return {"account": acc.public_account(account)}


@router.get("/api/progress")
async def get_progress(account_id: str = Depends(_require_account)):
    engine = _engine_or_503()
    return acc.get_progress(engine, account_id)


@router.put("/api/progress")
async def put_progress(request: Request, account_id: str = Depends(_require_account)):
    engine = _engine_or_503()
    # EV-32: el token que borró los datos de la cuenta ya no puede
    # guardar: un PUT tardío (debounce o pestaña que aún no procesó
    # el cierre) recreaba el snapshot borrado y la cuenta renacía
    # en falsa recuperación. Un acceso nuevo emite otro token.
    if acc.is_deleted_token(engine, account_id, _bearer_token(request)):
        raise HTTPException(
            status_code=409,
            detail={"errors": {"progress": "Esta sesión ya no puede guardar datos tras el borrado. Accede de nuevo con tu código."}},
        )
    body = await _json_body(request)
    import json as _json

    if len(_json.dumps(body)) > MAX_PROGRESS_BYTES:
        raise HTTPException(status_code=413, detail="Los datos superan el tamaño máximo permitido.")
    updates: Dict[str, Any] = {}
    for key in ("progress", "cv", "report"):
        if key in body:
            if body[key] is not None and not isinstance(body[key], (dict, list)):
                raise HTTPException(
                    status_code=422,
                    detail={"errors": {key: "Formato de datos no válido."}},
                )
            updates[key] = body[key]
    # EV-27/EV-33/EV-34 (defensa en profundidad): ningún dato de
    # evaluación se guarda en esta cuenta sin identidad probada.
    # Un PUT con datos (persona, actividades, CV o informe)
    # exige personal.sessionId exactamente igual a la cuenta y
    # un contacto que coincida con un canal de la cuenta sin
    # contradecir ninguno. El sessionId sellado sobre campos de
    # otra persona, la ausencia de sessionId o de contacto, y
    # los datos sin personal (solo CV/informe/juegos) se
    # rechazan: eran las vías por las que un snapshot ajeno
    # podía cementarse en la fila de otra cuenta. Un canal que
    # la cuenta aún no tiene no contradice si otro canal
    # coincide (el registro puede añadirlo).
    def _digits(value: str) -> str:
        digits = "".join(ch for ch in (value or "") if ch.isdigit())
        return digits[2:] if digits.startswith("00") else digits

    def _meaningful(value: Any) -> bool:
        if isinstance(value, dict):
            return len(value) > 0
        if isinstance(value, list):
            return len(value) > 0
        return bool(value)

    progress = updates.get("progress")
    personal = progress.get("personal") if isinstance(progress, dict) else None
    game = progress.get("game") if isinstance(progress, dict) else None
    has_data = False
    if isinstance(personal, dict):
        has_data = bool(
            str(personal.get("firstName") or "").strip()
            or str(personal.get("lastName") or "").strip()
            or str(personal.get("email") or "").strip()
            or str(personal.get("whatsapp") or "").strip()
            or str(personal.get("contactKey") or "").strip()
            or _meaningful(personal.get("jobPreferences"))
            or _meaningful(personal.get("softSkills"))
            or _meaningful(personal.get("logs"))
        )
    if isinstance(progress, dict) and _meaningful(progress.get("completedGames")):
        has_data = True
    if isinstance(game, dict) and (
        _meaningful(game.get("completedGames"))
        or _meaningful(game.get("gameLogs"))
        or _meaningful(game.get("softSkills"))
        or game.get("currentGameId")
    ):
        has_data = True
    cv = updates.get("cv")
    if isinstance(cv, dict) and (cv.get("cvFile") or cv.get("cvAnalysis")):
        has_data = True
    if _meaningful(updates.get("report")):
        has_data = True
    if has_data:
        def _reject() -> None:
            raise HTTPException(
                status_code=422,
                detail={"errors": {"progress": "Los datos no pertenecen a esta cuenta."}},
            )

        if not isinstance(personal, dict):
            _reject()
        if personal.get("sessionId") != account_id:
            _reject()
        snap_email = acc.normalize_email(str(personal.get("email") or ""))
        snap_phone_raw = str(personal.get("whatsapp") or "")
        if not snap_email and not snap_phone_raw.strip():
            contact_key = str(personal.get("contactKey") or "")
            if contact_key.startswith("email:"):
                snap_email = acc.normalize_email(contact_key[len("email:"):])
            elif contact_key.startswith("whatsapp:"):
                snap_phone_raw = contact_key[len("whatsapp:"):]
        snap_phone = _digits(snap_phone_raw)
        account = acc.find_account_by_id(engine, account_id)
        if not account:
            raise HTTPException(status_code=401, detail="Sesión no válida. Accede con tu código.")
        account_email = acc.normalize_email(str(account.get("email") or ""))
        account_phone = _digits(str(account.get("phone") or ""))
        contradicts = (snap_email and account_email and snap_email != account_email) or (
            snap_phone and account_phone and snap_phone != account_phone
        )
        matches = (snap_email and account_email and snap_email == account_email) or (
            snap_phone and account_phone and snap_phone == account_phone
        )
        if contradicts or not matches:
            _reject()
    # EV-39: solo se pasan las claves presentes en el cuerpo.
    # Un PUT completo con report nulo limpia el informe guardado
    # (p. ej. el de un snapshot ajeno sustituido en recuperación);
    # una clave ausente no toca lo guardado.
    acc.save_progress(engine, account_id, **updates)
    return {"status": "guardado"}


@router.delete("/api/account/data")
async def delete_account_data(request: Request, account_id: str = Depends(_require_account)):
    """Borra progreso, CV e informe de la cuenta. La cuenta queda vacía."""
    engine = _engine_or_503()
    acc.delete_account_data(engine, account_id, deleted_token=_bearer_token(request))
    return {"status": "datos_borrados"}
