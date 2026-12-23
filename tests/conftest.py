"""Entorno común de las pruebas: clave de firma, modo desarrollo y ruta del proyecto."""
import os
import sys

os.environ.setdefault("SECRET_KEY", "clave-solo-para-tests-de-32-caracteres-min")
os.environ.setdefault("APP_ENV", "development")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))


def finish_registration(client, response, email):
    """Termina el registro como lo hace la persona: con el código del correo.

    Si la respuesta ya trae sesión (o es un error), la devuelve tal cual.
    """
    if response.status_code != 200 or response.json().get("status") != "codigo_enviado":
        return response
    verified = client.post("/api/auth/verify-code",
                           json={"email": email, "code": response.json()["dev_code"]})
    assert verified.status_code == 200, verified.text
    body = verified.json()
    # El código del registro no cuenta para los límites de lo que se prueba después.
    from sqlalchemy import text

    from backend import accounts as acc

    with acc.get_engine().begin() as conn:
        conn.execute(text("DELETE FROM login_codes WHERE account_id = :id"), {"id": body["account"]["id"]})
    body.update(status="registrado", user_id=body["account"]["id"], existing=False)

    class Finished:
        status_code = 200
        text = verified.text

        def json(self):
            return body

    return Finished()
