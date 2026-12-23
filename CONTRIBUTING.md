# Cómo contribuir

Gracias por ayudar a mejorar EvalúaTE. Parte de las personas que lo
usan son neurodivergentes o tienen discapacidad intelectual: cada
cambio se mide primero por su accesibilidad y su claridad.

## Flujo de trabajo

1. Crea una rama desde `main`.
2. Haz el cambio y pásale las pruebas (abajo).
3. Abre un pull request y rellena la plantilla.

`main` está protegida. Un cambio solo entra con los trabajos `backend`,
`frontend` y `navegador` en verde, y lo que entra se publica en
producción.

## Pruebas

```bash
# Backend
SECRET_KEY=clave-solo-para-las-pruebas-automaticas-0001 APP_ENV=development python -m pytest -q tests

# Web
cd nuevo-frontend
npm run lint
npm test
npm run build
```

Las pruebas en navegador (recorrido completo y axe) están explicadas
en el README.

## Reglas

- Castellano en la interfaz, los comentarios y los mensajes de commit.
- WCAG 2.2 AA como mínimo: teclado, foco visible, objetivos de 44 px,
  sin temporizadores ni arrastrar. axe sin fallos en claro y en oscuro.
- Si cambias las escenas de `nuevo-frontend/src/data/games.ts`,
  regenera `backend/scoring_key.json` en el mismo cambio.
- Si cambia qué datos se tratan, actualiza la política de privacidad.
- Ninguna clave ni dato personal real en el código, las pruebas o las
  capturas. En las pruebas, correos de `example.com`.
- Nada de recursos de terceros en la web (tipografías, imágenes,
  scripts): todo se sirve desde el propio dominio.

## Seguridad

Las vulnerabilidades no se comunican en incidencias públicas: mira
[SECURITY.md](SECURITY.md).
