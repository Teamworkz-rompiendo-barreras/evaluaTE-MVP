# EvalúaTE

[![Tests](https://github.com/Teamworkz-rompiendo-barreras/evaluaTE-MVP/actions/workflows/tests.yml/badge.svg)](https://github.com/Teamworkz-rompiendo-barreras/evaluaTE-MVP/actions/workflows/tests.yml)

Evaluación de empleabilidad de Teamworkz, pensada para que cualquier
persona pueda hacerla a su ritmo. En producción en
https://evaluate.teamworkz.co

## Qué hace

1. La persona se registra con su correo. No hay contraseña: entra con
   un código que recibe por correo o con su código de recuperación.
2. Hace 10 actividades breves de situaciones reales de trabajo, sin
   temporizador y con pausa.
3. Si quiere, sube su CV en PDF.
4. Recibe un informe con sus competencias y los pasos siguientes, que
   puede descargar en PDF.

Puede borrar sus datos cuando quiera desde la propia web.

## Arquitectura

```
Navegador ──► Vercel ─┬─► web estática (nuevo-frontend/dist)
                      └─► /api/* ──► función de Python (api/index.py ──► backend/)
                                          ├─► base de datos (MySQL o TiDB)
                                          └─► correo saliente (SMTP)
```

| Carpeta | Qué contiene |
| --- | --- |
| `nuevo-frontend/` | Web en React 18, TypeScript, Vite y Tailwind. |
| `backend/` | API en FastAPI: cuentas, progreso, informe y PDF. Detalle en `backend/README.md`. |
| `api/index.py` | Entrada de la API en Vercel. |
| `tests/` | Pruebas del backend (pytest). |
| `e2e/` | Pruebas en navegador: recorrido completo y accesibilidad (Playwright y axe). |
| `docs/` | Notas de contenido de las actividades. |
| `vercel.json` | Compilación, cabeceras de seguridad y reescrituras. |

## Requisitos

- Node 24 (el número está en `.nvmrc`).
- Python 3.12.

## Puesta en marcha

```bash
cp .env.example .env            # y rellena SECRET_KEY

# API, en el puerto 8080
python -m venv venv
source venv/bin/activate        # en Windows: venv\Scripts\activate
pip install -r api/requirements.txt uvicorn
cd backend && python main.py

# Web, en el puerto 3005 (otra terminal)
cd nuevo-frontend
npm ci
npm run dev
```

La web de desarrollo reenvía `/api` al puerto 8080. Con
`APP_ENV=development` y sin `DATABASE_URL`, las cuentas se guardan en
una base SQLite temporal y el código de acceso llega en la respuesta de
la API en lugar de por correo.

El recorrido completo es `/register/contact`, `/register/preferences`,
`/games`, `/upload-cv` y `/resultados`.

## Variables de entorno

Backend:

| Variable | Para qué |
| --- | --- |
| `SECRET_KEY` | Firma de las sesiones. Obligatoria, larga y aleatoria. |
| `APP_ENV` | `development` en local. En producción no se define. |
| `DATABASE_URL` | Base de datos MySQL o TiDB. Sin ella, en desarrollo se usa SQLite. |
| `SMTP_SERVER`, `SMTP_PORT`, `EMAIL_USER`, `EMAIL_PASSWORD` | Envío del código de acceso por correo. |
| `EMAIL_FROM` | Remitente de esos correos. |
| `PRIVACY_VERSION` | Versión del texto de privacidad que se anota en cada consentimiento. |

Web (se leen al compilar):

| Variable | Para qué |
| --- | --- |
| `VITE_SENTRY_DSN` | Opcional. Registro de errores, que solo se carga si la persona acepta el aviso de cookies. |
| `VITE_APP_VERSION` | Opcional. Versión que acompaña a cada error registrado. |

Ninguna clave va al repositorio. Los archivos `.env` están ignorados.

## Pruebas

```bash
# Backend
pip install -r api/requirements.txt pytest httpx
SECRET_KEY=clave-solo-para-las-pruebas-automaticas-0001 APP_ENV=development python -m pytest -q tests

# Web
cd nuevo-frontend
npm run lint      # estilo y accesibilidad del código
npm test          # lógica
npm run build     # tipos y compilación
```

Pruebas en navegador, contra la API real y la web compilada, con las
mismas cabeceras y reescrituras que producción:

```bash
python e2e/make_cv.py           # CV de prueba
SECRET_KEY=clave-solo-para-pruebas-en-navegador APP_ENV=development \
  python -m uvicorn e2e.server:app --port 18080 &

cd e2e
npm ci
npx playwright install chromium
npx playwright test
```

Recorren el registro, las 10 actividades, la subida del CV, el informe
y el PDF, en móvil y en escritorio, y pasan axe (WCAG 2.2 AA) en modo
claro y oscuro por cada pantalla.

Todo esto se ejecuta en cada pull request
(`.github/workflows/tests.yml`).

## Puntuación de las actividades

Las escenas y su puntuación están en `nuevo-frontend/src/data/games.ts`
(criterios en `docs/escenas.md`). El servidor recalcula la puntuación
con `backend/scoring_key.json`, que se genera a partir de ese archivo.
Si cambias las escenas, regenera la clave y súbela en el mismo cambio:

```bash
cd nuevo-frontend
UPDATE_SCORING_KEY=1 npx tsx --test src/utils/gameScoring.test.ts
```

## Despliegue

Vercel está conectado al repositorio. Cada pull request tiene su
despliegue de prueba y lo que se fusiona en `main` se publica en
producción. `main` está protegida: un cambio solo entra con los
trabajos `backend`, `frontend` y `navegador` en verde.

`vercel.json` define la compilación, las cabeceras de seguridad
(incluida la política de seguridad de contenido, que no admite scripts
en línea ni recursos de otros dominios) y las reescrituras. Un fichero
que no existe responde 404 y no la portada.

## Accesibilidad y privacidad

- Objetivo WCAG 2.2 AA. El estado está en
  https://evaluate.teamworkz.co/accesibilidad
- Qué datos se tratan y cómo borrarlos está en
  https://evaluate.teamworkz.co/privacidad
- La web no carga nada de terceros: tipografías e imágenes se sirven
  desde el propio dominio.

## Contribuir y seguridad

- Cómo proponer cambios: [CONTRIBUTING.md](CONTRIBUTING.md).
- Cómo avisar de una vulnerabilidad: [SECURITY.md](SECURITY.md).

## Licencia

Pendiente de decidir por Teamworkz. Contacto: hola@teamworkz.co
