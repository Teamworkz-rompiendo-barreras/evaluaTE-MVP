# backend/main.py
import json
import logging
import os
import base64
import uuid as uuid_lib
import datetime
from typing import Any, Dict, Optional
from sqlalchemy import create_engine, text
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile, Depends

try:
    from backend.env_loader import load_backend_env
except ImportError:
    from env_loader import load_backend_env

load_backend_env()
from fastapi.middleware.cors import CORSMiddleware

try:
    from backend.auth import get_current_user, create_access_token, decode_token_sub
    from backend.pdf_service import router as pdf_router
    from backend.auth_login import router as auth_router
    from backend import accounts as acc
    from backend.report_engine import run_employability_analysis
    from backend.game_scoring import score_answers
except ImportError:
    from auth import get_current_user, create_access_token, decode_token_sub
    from pdf_service import router as pdf_router
    from auth_login import router as auth_router
    import accounts as acc
    from report_engine import run_employability_analysis
    from game_scoring import score_answers

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

database_engine = None
_database_url = os.getenv("BACKEND_DATABASE_URL", "") or os.getenv("DATABASE_URL", "")
if _database_url:
    try:
        database_engine = create_engine(_database_url, pool_pre_ping=True, pool_recycle=300)
        logger.info("TiDB/MySQL inicializada en API Gateway.")
    except Exception as _e:
        logger.warning(f"Fallo de conexión TiDB en Gateway: {_e}")

app = FastAPI(title="EvaluaTE API Gateway", version="6.0.0 Serverless")

origins = [
    "http://localhost:3005",
    "http://127.0.0.1:3005",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "https://evaluate.teamworkz.co",
    "https://evalua-te-mvp.vercel.app",
]

# EV-40: ninguna respuesta de la API se cachea. vercel.json
# aplicaba «Cache-Control: public, max-age=3600, s-maxage=3600»
# a /(.*), incluidas las rutas /api: el navegador (y la CDN,
# por s-maxage) guardaban GET /api/progress y GET /api/auth/me
# de una cuenta y los servían a la siguiente sesión en el mismo
# dispositivo, porque la clave de caché es la URL y no el token.
# Tras completar C su recuperación, A reentró y recibió el
# snapshot cacheado de C: se clasificó ajeno y A cayó en falsa
# recuperación con su fila intacta en el servidor (E2E
# 2026-12-22, reproducido en local con la cabecera). Además de
# corregir vercel.json, la API lo garantiza por sí misma.
@app.middleware("http")
async def no_store_api_responses(request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
        response.headers["Vary"] = "Authorization"
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_origin_regex=r"https://evalua-te-mvp.*\.vercel\.app",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(pdf_router)
app.include_router(auth_router)


import re as _re

_EMAIL_RE = _re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$")
_E164_RE = _re.compile(r"^\+[1-9]\d{7,14}$")

# Tamaño máximo del CV. El formulario avisa del mismo límite.
MAX_CV_BYTES = 10 * 1024 * 1024


def validate_contact_channel(email: str, whatsapp: str = "") -> Dict[str, str]:
    """Registro solo con correo (auditoría WhatsApp 2026-12-22).

    El correo sirve para enviarte el código de acceso y tu informe.
    WhatsApp ya no se pide ni se guarda en cuentas nuevas.
    """
    errors: Dict[str, str] = {}
    email = (email or "").strip()
    if not email:
        errors["email"] = "Escribe tu correo electrónico. Lo usaremos para enviarte tu código de acceso y tu informe."
        errors["contact"] = errors["email"]
        return errors
    if not _EMAIL_RE.match(email):
        errors["email"] = "Escribe un correo válido, por ejemplo nombre@correo.com."
    return errors

@app.post("/api/register/contact")
async def register_contact(request: Request):
    """Registro paso 1: valida el canal de contacto y emite la sesión.

    Sin canal válido devuelve 422 con errores por campo para que el
    frontend los muestre junto a cada campo (nunca silencio).
    """
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail={"errors": {"contact": "Datos no válidos. Revisa el formulario."}})

    first_name = str(body.get("firstName", "")).strip()
    last_name = str(body.get("lastName", "")).strip()
    email = str(body.get("email", "")).strip()
    whatsapp = str(body.get("whatsapp", "")).strip()

    errors = validate_contact_channel(email, whatsapp)
    if not first_name:
        errors["firstName"] = "El nombre es obligatorio."
    if not last_name:
        errors["lastName"] = "Los apellidos son obligatorios."
    if not body.get("dataConsent"):
        errors["dataConsent"] = "Debes aceptar la política de privacidad."

    if errors:
        raise HTTPException(status_code=422, detail={"errors": errors})

    # EV-15: el registro crea o enlaza la cuenta por contacto
    # normalizado y la sesión pasa a ser de cuenta (7 días). Sin base
    # de datos se mantiene la sesión temporal anterior y el login por
    # código responderá 503 hasta configurar DATABASE_URL.
    engine = acc.get_engine()
    if engine is not None:
        try:
            # EV-23: si el contacto ya tiene cuenta, el registro no
            # emite sesión: solo quien ya tiene sesión válida de esa
            # cuenta (reenvío del paso 1) continúa; el resto debe
            # acceder con su código en /acceso. Conocer el correo o el
            # WhatsApp de otra persona no abre su evaluación.
            auth_header = request.headers.get("authorization", "")
            bearer = auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else ""
            authenticated_id = decode_token_sub(bearer)
            account, existing = acc.create_or_link_account(
                engine, first_name, last_name, email, whatsapp,
                authenticated_account_id=authenticated_id,
            )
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
            access_token = create_access_token(
                data={"sub": account["id"], "type": "account", "sv": acc.session_version(account)},
                expires_delta=datetime.timedelta(days=acc.ACCOUNT_TOKEN_DAYS),
            )
            # Código de recuperación solo al crear la cuenta: se
            # muestra una vez y la persona lo guarda. En reenvíos
            # con sesión no se rota en silencio; puede regenerarlo
            # desde su cuenta.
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
                "access_token": access_token,
                "token_type": "bearer",
                "channel": "email",
            }
        except Exception as _e:
            logger.error(f"No se pudo crear la cuenta en el registro: {_e}")

    user_id = f"usr_{uuid_lib.uuid4().hex}"
    access_token = create_access_token(data={"sub": user_id})
    return {
        "status": "registrado",
        "existing": False,
        "user_id": user_id,
        "account": None,
        "access_token": access_token,
        "token_type": "bearer",
        "channel": "email",
    }


@app.post("/api/informe-ia/feedback")
async def submit_feedback(request: Request, user_id: str = Depends(get_current_user)):
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="JSON inválido")

    record_id = str(uuid_lib.uuid4())
    rating = body.get("rating", "No especificado")
    comment = body.get("comment", "")
    timestamp = datetime.datetime.now(datetime.timezone.utc).isoformat()

    if not database_engine:
        raise HTTPException(status_code=503, detail="Base de datos de métricas inactiva")

    try:
        with database_engine.begin() as conn:
            conn.execute(
                text("INSERT INTO feedback_ia (id, user_id, rating, comment, timestamp) VALUES (:id, :user_id, :rating, :comment, :timestamp)"),
                {"id": record_id, "user_id": user_id, "rating": rating, "comment": comment, "timestamp": timestamp}
            )
    except Exception as _e:
        logger.error(f"Error al guardar feedback: {_e}")
        raise HTTPException(status_code=500, detail="Error de persistencia en métricas")

    return {"status": "registrado", "id": record_id}


@app.get("/api/report/latest")
async def get_latest_report(user_id: str = Depends(get_current_user)) -> Dict[str, Any]:
    if not database_engine:
        raise HTTPException(status_code=503, detail="Base de datos temporalmente desconectada.")

    try:
        with database_engine.connect() as conn:
            result = conn.execute(
                text("SELECT report_json FROM employability_reports WHERE user_id = :user_id ORDER BY created_at DESC LIMIT 1"),
                {"user_id": user_id}
            ).fetchone()

        if not result:
            raise HTTPException(status_code=404, detail="No se encontró ningún informe asociado a este perfil.")

        row = dict(result._mapping)
        raw_json = row.get("report_json")
        stored = json.loads(raw_json) if isinstance(raw_json, str) else (raw_json or {})
        # Informe ya guardado: al renderizarlo, solo bandas de
        # evidencia, sin «NN/100» ni textos antiguos con sesgo.
        try:
            from backend.deterministic_report import apply_evidence_bands
        except ImportError:
            from deterministic_report import apply_evidence_bands
        return apply_evidence_bands(stored) if isinstance(stored, dict) else stored
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error extrayendo reporte de BD: {e}")
        raise HTTPException(status_code=500, detail="Error interno de persistencia.")


@app.post("/api/analyze")
async def analyze_cv(
    request: Request,
    cv_file: Optional[UploadFile] = File(None),
    file: Optional[UploadFile] = File(None),
    game_results: str = Form("{}"),
    preferences: str = Form("{}"),
    user_id: str = Depends(get_current_user)
):
    try:
        games_data = json.loads(game_results)
        prefs_data = json.loads(preferences)
    except json.JSONDecodeError:
        games_data, prefs_data = {}, {}

    # EV-02/EV-01: el análisis exige el canal de contacto del registro.
    # Sin canal válido se devuelve 422 estructurado, nunca silencio.
    channel_errors = validate_contact_channel(
        str(prefs_data.get("email", "")), str(prefs_data.get("whatsapp", ""))
    )
    if channel_errors:
        raise HTTPException(status_code=422, detail={"errors": channel_errors})

    # EV-34: con sesión de cuenta, el análisis solo acepta las
    # preferencias de esa cuenta. Antes cualquier prefs con un
    # canal válido generaba el informe y lo guardaba en la
    # cuenta del token: un estado local ajeno podía producir y
    # cementar el informe de otra persona bajo esta sesión.
    if user_id.startswith("acc_"):
        engine = acc.get_engine()
        account = acc.find_account_by_id(engine, user_id) if engine is not None else None
        if not account:
            raise HTTPException(status_code=401, detail="Sesión no válida. Accede con tu código.")

        def _digits(value: str) -> str:
            digits = "".join(ch for ch in (value or "") if ch.isdigit())
            return digits[2:] if digits.startswith("00") else digits

        prefs_email = acc.normalize_email(str(prefs_data.get("email", "")))
        prefs_phone = _digits(str(prefs_data.get("whatsapp", "")))
        account_email = acc.normalize_email(str(account.get("email") or ""))
        account_phone = _digits(str(account.get("phone") or ""))
        contradicts = (prefs_email and account_email and prefs_email != account_email) or (
            prefs_phone and account_phone and prefs_phone != account_phone
        )
        matches = (prefs_email and account_email and prefs_email == account_email) or (
            prefs_phone and account_phone and prefs_phone == account_phone
        )
        if contradicts or not matches:
            raise HTTPException(
                status_code=422,
                detail={"errors": {"contact": "Los datos no pertenecen a esta cuenta."}},
            )
        account_name = " ".join(
            part for part in [str(account.get("first_name") or "").strip(), str(account.get("last_name") or "").strip()] if part
        )
        prefs_name = " ".join(str(prefs_data.get("fullName", "")).split())
        if account_name and prefs_name and prefs_name.lower() != account_name.lower():
            raise HTTPException(
                status_code=422,
                detail={"errors": {"contact": "Los datos no pertenecen a esta cuenta."}},
            )

    candidate_name = prefs_data.get("fullName", "Candidato")
    actual_file = cv_file or file
    pdf_bytes = None

    if actual_file:
        pdf_bytes = await actual_file.read()
    else:
        try:
            body = await request.json()
            b64_data = body.get("file_base64", "")
            if "," in b64_data: b64_data = b64_data.split(",")[1]
            if b64_data: pdf_bytes = base64.b64decode(b64_data)
        except Exception:
            pass

    if not pdf_bytes:
        raise HTTPException(status_code=400, detail="Documento PDF ausente o ilegible.")
    if len(pdf_bytes) > MAX_CV_BYTES:
        raise HTTPException(
            status_code=413,
            detail="El archivo es demasiado grande. Sube un PDF de 10 MB como máximo.",
        )
    if not pdf_bytes.lstrip()[:5].startswith(b"%PDF-"):
        raise HTTPException(
            status_code=415,
            detail="El archivo no es un PDF. Guarda tu CV como PDF y súbelo de nuevo.",
        )

    # Con las respuestas de las actividades, la puntuación se
    # recalcula aquí y sustituye a la que envía el navegador. Sin
    # la clave "answers" (navegador con una versión anterior en
    # caché) se acepta la enviada, para no dejar a nadie sin informe.
    if isinstance(games_data, dict) and isinstance(games_data.get("answers"), dict):
        games_data["softSkills"] = score_answers(games_data["answers"])

    # Sin actividades hechas no se inventa ninguna competencia: la
    # lista queda vacía y el informe lo dice.
    soft_skills_data = games_data.get("softSkills") if isinstance(games_data, dict) else None
    soft_skills_data = [s for s in (soft_skills_data or []) if isinstance(s, dict)]
    avg_soft = 70
    if soft_skills_data:
        try:
            avg_soft = int(sum(s.get("score", 0) for s in soft_skills_data) / len(soft_skills_data))
        except Exception:
            pass

    # Sin índice global visible: este valor interno solo decide el
    # nivel Junior/Mid de los roles; el informe muestra bandas por
    # competencia y nunca promedia competencias distintas.
    employability_score = min(100, avg_soft)
    level = "alto" if employability_score >= 80 else "medio"

    def _safe_score(skill_obj):
        try:
            return int(skill_obj.get("score", 100)) if isinstance(skill_obj, dict) else 100
        except (ValueError, TypeError):
            return 100

    sorted_skills = sorted(soft_skills_data, key=_safe_score)
    lowest_skills = [s.get("skill") for s in sorted_skills[:2] if isinstance(s, dict) and s.get("skill")]
    lowest_skills_str = ", ".join(lowest_skills) if lowest_skills else "No especificadas"

    result = await run_employability_analysis(
        pdf_bytes=pdf_bytes,
        user_id=user_id,
        games_data=games_data,
        prefs_data=prefs_data,
        employability_score=employability_score,
        level=level,
        lowest_skills_str=lowest_skills_str,
        candidate_name=candidate_name,
        database_engine=database_engine,
    )

    if result.get("status") == "error":
        raise HTTPException(status_code=502, detail=result.get("error", "Fallo en el análisis de IA."))

    # EV-15: con sesión de cuenta, el informe queda guardado en la
    # cuenta para recuperarlo al volver a acceder.
    if user_id.startswith("acc_"):
        engine = acc.get_engine()
        if engine is not None:
            try:
                acc.save_progress(engine, user_id, report=result)
            except Exception as _e:
                logger.warning(f"No se pudo guardar el informe en la cuenta: {_e}")

    return result


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8080, reload=False)
