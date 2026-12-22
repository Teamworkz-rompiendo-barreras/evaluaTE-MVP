# Backend de EvalúaTE

API en FastAPI. La instalación, las variables de entorno y las pruebas
están en el `README.md` de la raíz.

| Archivo | Qué hace |
| --- | --- |
| `main.py` | Aplicación, registro, análisis del CV e informe. |
| `auth.py`, `auth_login.py` | Sesiones, acceso por código de correo y código de recuperación, progreso y borrado de datos. |
| `accounts.py` | Cuentas, códigos, límites de intentos y consentimientos. |
| `game_scoring.py`, `scoring_key.json` | Recálculo en servidor de la puntuación de las actividades. |
| `deterministic_report.py` | Informe con reglas fijas (el que se usa por defecto). |
| `report_engine.py`, `prompt_config.py`, `pii_masking.py` | Redacción opcional con IA. |
| `cv_analyzer.py`, `cv_structure_analyzer.py` | Lectura del CV en PDF. |
| `pdf_service.py`, `pdf_accessible.py` | PDF del informe. |
