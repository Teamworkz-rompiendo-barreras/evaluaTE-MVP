# Instrucciones para asistentes de código

EvalúaTE es la evaluación de empleabilidad de Teamworkz. Parte de sus
usuarios son personas neurodivergentes o con discapacidad intelectual:
la accesibilidad y la claridad del texto van antes que cualquier otra
cosa.

## Estructura

- `nuevo-frontend/`: web en React 18, TypeScript estricto, Vite y Tailwind.
- `backend/`: API en FastAPI. `api/index.py` es la entrada en Vercel.
- `tests/`: pruebas del backend (pytest).
- `e2e/`: pruebas en navegador (Playwright y axe).
- `vercel.json`: compilación, cabeceras de seguridad y reescrituras.

## Reglas

- Idioma: castellano en la interfaz, los comentarios y los mensajes de commit.
- Accesibilidad: WCAG 2.2 AA como mínimo. Todo se maneja con teclado,
  el foco se ve, los objetivos miden al menos 44 px, no hay
  temporizadores ni arrastrar. axe no puede dar ningún fallo, ni en
  modo claro ni en oscuro.
- Texto: frases cortas y directas, sin tecnicismos. El informe describe
  la evidencia observada, nunca a la persona, y no muestra «NN/100».
- Puntuación: las escenas están en `nuevo-frontend/src/data/games.ts`.
  Si cambian, hay que regenerar `backend/scoring_key.json` en el mismo
  cambio (ver el README).
- Privacidad: ningún recurso de terceros en la web (tipografías e
  imágenes se sirven desde el propio dominio). Sentry solo se carga
  si la persona acepta. Si cambia qué datos se tratan, se actualiza la
  política de privacidad.
- Seguridad: ninguna clave en el repositorio. La política de seguridad
  de contenido de `vercel.json` no admite scripts en línea.
- No añadir dependencias sin necesidad: la web tiene que ser ligera.

## Antes de dar un cambio por bueno

```bash
SECRET_KEY=clave-solo-para-las-pruebas-automaticas-0001 APP_ENV=development python -m pytest -q tests
cd nuevo-frontend && npm run lint && npm test && npm run build
```

`main` está protegida: cada cambio entra por pull request con los
trabajos `backend`, `frontend` y `navegador` en verde. Lo que se
fusiona en `main` se publica en producción.
