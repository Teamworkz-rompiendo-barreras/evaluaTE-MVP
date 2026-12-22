# EvalúaTE

Evaluación de empleabilidad de Teamworkz. La persona se registra, hace
10 actividades de situaciones de trabajo, puede subir su CV y recibe un
informe con sus competencias y pasos siguientes.

## Estructura

- `backend/`: API en Python con FastAPI (cuentas, progreso, informe y PDF).
- `api/index.py`: entrada de la API en Vercel.
- `nuevo-frontend/`: web en React, TypeScript y Vite.
- `tests/`: tests del backend.
- `docs/`: notas de contenido y de migración.

## Puesta en marcha

Backend (puerto 8080):

```bash
python -m venv venv
source venv/bin/activate        # En Windows: venv\Scripts\activate
pip install -r api/requirements.txt uvicorn
cp backend/env.example backend/.env   # y rellena los valores
cd backend && python main.py
```

Frontend (puerto 3005):

```bash
cd nuevo-frontend
npm install
npm run dev
```

El recorrido completo es `/register/contact`, `/register/preferences`,
`/games`, `/upload-cv` y `/resultados`.

## Variables de entorno

Backend:

| Variable | Para qué |
| --- | --- |
| `SECRET_KEY` | Firma de las sesiones. Obligatoria, larga y aleatoria. |
| `DATABASE_URL` | Base de datos (MySQL o TiDB). Sin ella, en desarrollo se usa SQLite. |
| `APP_ENV` | `development` en local. En producción no se define. |
| `SMTP_SERVER`, `SMTP_PORT`, `EMAIL_USER`, `EMAIL_PASSWORD` | Envío del código de acceso por correo. |
| `GEMINI_API_KEY`, `ENABLE_AI_REPORT` | Opcionales. Sin ellas el informe se redacta con reglas fijas. |
| `PRIVACY_VERSION` | Versión del texto de privacidad que se anota en cada consentimiento. |

Frontend: `VITE_SENTRY_DSN` (opcional, registro de errores; solo se carga
si la persona acepta el aviso de cookies).

Ninguna clave va al repositorio. Los archivos `.env` están ignorados.

## Pruebas

```bash
pip install -r api/requirements.txt pytest httpx
SECRET_KEY=clave-solo-para-tests APP_ENV=development python -m pytest -q tests

cd nuevo-frontend
npm test          # lógica
npm run typecheck # tipos
npm run build
```

Las mismas pruebas se ejecutan en cada pull request
(`.github/workflows/tests.yml`).

## Puntuación de las actividades

Las escenas y su puntuación están en `nuevo-frontend/src/data/games.ts`.
El servidor recalcula la puntuación con `backend/scoring_key.json`, que
se genera a partir de ese archivo. Si cambias las escenas, regenera la
clave y súbela en el mismo cambio:

```bash
cd nuevo-frontend
UPDATE_SCORING_KEY=1 npx tsx --test src/utils/gameScoring.test.ts
```

## Despliegue

Vercel construye el frontend y publica la API según `vercel.json`. Las
cabeceras de seguridad (incluida la política de seguridad de contenido)
están en ese mismo archivo.
