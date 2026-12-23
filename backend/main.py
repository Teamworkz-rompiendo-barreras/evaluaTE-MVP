# backend/main.py
"""API de EvalúaTE: registro, informe y valoración. El acceso, la cuenta
y el progreso están en auth_login.py; el PDF, en pdf_service.py."""
import json
import logging
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from fastapi import Depends, FastAPI, File, Form, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

try:
    from backend.env_loader import load_backend_env
except ImportError:
    from env_loader import load_backend_env

load_backend_env()

try:
    from backend import accounts as acc
    from backend.auth import account_token, decode_token_sub, get_current_account
    from backend.auth_login import NOT_YOUR_DATA, json_object, router as auth_router
    from backend.errors import ApiError, UNAVAILABLE, field_errors, install_error_handlers
    from backend.game_scoring import score_answers
    from backend.pdf_service import router as pdf_router
except ImportError:
    import accounts as acc
    from auth import account_token, decode_token_sub, get_current_account
    from auth_login import NOT_YOUR_DATA, json_object, router as auth_router
    from errors import ApiError, UNAVAILABLE, field_errors, install_error_handlers
    from game_scoring import score_answers
    from pdf_service import router as pdf_router

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(title="EvalúaTE", version="7.0.0")
install_error_handlers(app)

# En Vercel la web y la API comparten dominio (también en las vistas
# previas), así que CORS solo hace falta para desarrollo local y para
# los dos dominios de producción.
origins = [
    "http://localhost:3005",
    "http://127.0.0.1:3005",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "https://evaluate.teamworkz.co",
    "https://evalua-te-mvp.vercel.app",
]


@app.middleware("http")
async def no_store_api_responses(request, call_next):
    """Ninguna respuesta de la API se guarda en caché: la clave de caché
    es la URL y no el token, y una cuenta vería los datos de otra."""
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
        response.headers["Vary"] = "Authorization"
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(pdf_router)
app.include_router(auth_router)

# Tamaño máximo del CV. Vercel corta las peticiones de más de 4,5 MB.
MAX_CV_BYTES = 4 * 1024 * 1024
MAX_COMMENT_LENGTH = 2000
CV_TOO_LARGE = "El archivo es demasiado grande. Sube un PDF de 4 MB como máximo."
CV_NOT_PDF = "El archivo no es un PDF. Guarda tu CV como PDF y súbelo de nuevo."
REPORT_FAILED = "No hemos podido generar tu informe. Inténtalo de nuevo en unos minutos."


def _engine_or_503():
    engine = acc.get_engine()
    if engine is None:
        raise ApiError(503, UNAVAILABLE)
    return engine


def validate_contact_channel(email: str) -> Dict[str, str]:
    """El registro pide solo el correo: sirve para enviar el código de acceso."""
    errors: Dict[str, str] = {}
    email = (email or "").strip()
    if not email:
        errors["email"] = "Escribe tu correo electrónico. Lo usaremos para enviarte tu código de acceso."
        errors["contact"] = errors["email"]
    elif not acc.is_valid_email(email):
        errors["email"] = "Escribe un correo válido, por ejemplo nombre@correo.com."
    return errors


def _clean_name(value: Any) -> str:
    return " ".join(str(value or "").split())


@app.post("/api/register/contact")
async def register_contact(request: Request):
    """Registro: valida los datos y crea la cuenta o continúa con la de la sesión.

    Los errores llegan por campo para mostrarlos junto a cada uno.
    """
    body = await json_object(request)
    first_name = _clean_name(body.get("firstName"))
    last_name = _clean_name(body.get("lastName"))
    email = str(body.get("email") or "").strip()

    errors = validate_contact_channel(email)
    if not first_name:
        errors["firstName"] = "El nombre es obligatorio."
    elif len(first_name) > acc.MAX_NAME_LENGTH:
        errors["firstName"] = f"El nombre no puede tener más de {acc.MAX_NAME_LENGTH} caracteres."
    if not last_name:
        errors["lastName"] = "Los apellidos son obligatorios."
    elif len(last_name) > acc.MAX_NAME_LENGTH:
        errors["lastName"] = f"Los apellidos no pueden tener más de {acc.MAX_NAME_LENGTH} caracteres."
    if not body.get("dataConsent"):
        errors["dataConsent"] = "Debes aceptar la política de privacidad."
    if errors:
        raise field_errors(422, errors)

    engine = _engine_or_503()
    auth_header = request.headers.get("authorization", "")
    bearer = auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else ""
    authenticated_id = decode_token_sub(bearer)
    try:
        account, existing = acc.create_or_link_account(
            engine, first_name, last_name, email, authenticated_account_id=authenticated_id,
        )
    except Exception as exc:
        # Sin cuenta no hay sesión: nunca se entrega un acceso de invitado.
        logger.error("No se pudo crear la cuenta en el registro: %s", type(exc).__name__)
        raise ApiError(503, UNAVAILABLE)

    # Si el correo ya tiene cuenta, el registro no abre sesión: solo
    # continúa quien ya la tiene (reenvío del formulario). El resto
    # entra con su código. Conocer un correo ajeno no abre su evaluación.
    if existing and authenticated_id != account["id"]:
        return {
            "status": "cuenta_existente",
            "existing": True,
            "user_id": None,
            "account": None,
            "access_token": None,
            "token_type": "bearer",
            "channel": "email",
        }
    # El código de recuperación se entrega solo al crear la cuenta.
    recovery_code = None
    if not existing:
        recovery_code = acc.issue_recovery_code(engine, account["id"])
        account = acc.find_account_by_id(engine, account["id"]) or account
    return {
        "status": "registrado",
        "existing": existing,
        "user_id": account["id"],
        "account": acc.public_account(account),
        "recovery_code": recovery_code,
        "access_token": account_token(account),
        "token_type": "bearer",
        "channel": "email",
    }


@app.post("/api/informe-ia/feedback")
async def submit_feedback(request: Request, account: Dict[str, Any] = Depends(get_current_account)):
    """Valoración del informe por la persona."""
    body = await json_object(request)
    rating = body.get("rating")
    rating = str(rating)[:64] if isinstance(rating, (str, int, float)) and not isinstance(rating, bool) else "No especificado"
    comment = body.get("comment")
    comment = comment[:MAX_COMMENT_LENGTH] if isinstance(comment, str) else ""
    record_id = str(uuid.uuid4())
    try:
        with _engine_or_503().begin() as conn:
            conn.execute(
                text("INSERT INTO feedback_ia (id, user_id, rating, comment, timestamp) "
                     "VALUES (:id, :user_id, :rating, :comment, :timestamp)"),
                {"id": record_id, "user_id": account["id"], "rating": rating, "comment": comment,
                 "timestamp": datetime.now(timezone.utc).isoformat()},
            )
    except ApiError:
        raise
    except Exception as exc:
        logger.error("No se pudo guardar la valoración: %s", type(exc).__name__)
        raise ApiError(500, "No hemos podido guardar tu valoración. Inténtalo de nuevo en unos minutos.")
    return {"status": "registrado", "id": record_id}


def _json_form_object(raw: str) -> Dict[str, Any]:
    """Campo de formulario con JSON: siempre un objeto, aunque llegue otra cosa."""
    try:
        value = json.loads(raw or "{}")
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


@app.post("/api/analyze")
async def analyze_cv(
    cv_file: Optional[UploadFile] = File(None),
    game_results: str = Form("{}"),
    preferences: str = Form("{}"),
    account: Dict[str, Any] = Depends(get_current_account),
):
    """Genera el informe con las respuestas de las actividades, las
    preferencias y, si se ha subido, el CV (opcional)."""
    games_data = _json_form_object(game_results)
    prefs_data = _json_form_object(preferences)

    # El informe solo acepta los datos de la cuenta de la sesión: así
    # los de otra persona en el mismo dispositivo no generan ni dejan
    # guardado un informe bajo esta cuenta.
    if not acc.contact_belongs(account, prefs_data.get("email"), prefs_data.get("whatsapp")) or \
            acc.name_contradicts(account, prefs_data.get("fullName")):
        raise field_errors(422, {"contact": NOT_YOUR_DATA})

    pdf_bytes: Optional[bytes] = None
    if cv_file is not None:
        pdf_bytes = await cv_file.read(MAX_CV_BYTES + 1)
        if len(pdf_bytes) > MAX_CV_BYTES:
            raise ApiError(413, CV_TOO_LARGE)
        if not pdf_bytes:
            pdf_bytes = None
        elif not pdf_bytes.lstrip()[:5].startswith(b"%PDF-"):
            raise ApiError(415, CV_NOT_PDF)

    # La puntuación se calcula siempre aquí, a partir de las respuestas:
    # la cifra que envía el navegador no se usa. Sin actividades hechas
    # la lista queda vacía y el informe lo dice.
    soft_skills = score_answers(games_data.get("answers"))
    # Valor interno: solo decide el nivel de los roles sugeridos. El
    # informe muestra bandas por competencia y nunca una nota media.
    employability_score = (
        int(sum(s["score"] for s in soft_skills) / len(soft_skills)) if soft_skills else 0
    )
    candidate_name = acc.account_full_name(account) or _clean_name(prefs_data.get("fullName")) or "Persona candidata"

    try:
        from backend import report_engine
    except ImportError:
        import report_engine
    try:
        report = report_engine.build_report(
            pdf_bytes, soft_skills, games_data.get("completedGames"),
            prefs_data, employability_score, candidate_name,
        )
    except Exception as exc:
        logger.error("Fallo al generar el informe: %s", type(exc).__name__)
        raise ApiError(500, REPORT_FAILED)

    result = {"status": "completado", "report": report}
    engine = acc.get_engine()
    if engine is not None:
        report_engine.store_report(engine, account["id"], report, prefs_data, employability_score)
        # El informe queda en la cuenta para recuperarlo al volver a acceder.
        try:
            acc.save_progress(engine, account["id"], report=result)
        except Exception as exc:
            logger.warning("No se pudo guardar el informe en la cuenta: %s", type(exc).__name__)
    return result


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="0.0.0.0", port=8080, reload=False)
