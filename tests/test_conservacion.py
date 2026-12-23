"""Conservación: las cuentas sin actividad en dos años se borran solas."""
from datetime import timedelta

from sqlalchemy import create_engine, text
from sqlalchemy.pool import StaticPool

from backend import accounts as acc


def _engine():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    acc.reset_engine_for_tests(engine)
    acc._ensure_tables(engine)
    return engine


def _account(engine, email, days_ago, seen_days_ago=None, saved_days_ago=None):
    account, _ = acc.create_or_link_account(engine, "Ana", "Prueba", email, data_consent=True)
    ago = lambda days: acc._iso(acc._now() - timedelta(days=days))
    with engine.begin() as conn:
        conn.execute(text("UPDATE accounts SET created_at = :c, last_seen_at = :s WHERE id = :id"),
                     {"c": ago(days_ago), "s": None if seen_days_ago is None else ago(seen_days_ago),
                      "id": account["id"]})
        if saved_days_ago is not None:
            conn.execute(text("INSERT INTO account_progress (account_id, progress_json, updated_at) "
                              "VALUES (:id, '{}', :u)"), {"id": account["id"], "u": ago(saved_days_ago)})
    return account["id"]


def _count(engine, table, column, value):
    with engine.connect() as conn:
        return conn.execute(text(f"SELECT COUNT(*) FROM {table} WHERE {column} = :v"), {"v": value}).scalar()


def test_borra_solo_las_cuentas_sin_actividad_en_dos_anos():
    engine = _engine()
    old = _account(engine, "vieja@example.com", 800, saved_days_ago=790)
    recent_login = _account(engine, "entro@example.com", 900, seen_days_ago=10)
    recent_save = _account(engine, "guardo@example.com", 900, saved_days_ago=30)
    new = _account(engine, "nueva@example.com", 5)

    assert acc.purge_inactive_accounts(engine) == 1
    assert _count(engine, "accounts", "id", old) == 0
    assert _count(engine, "account_progress", "account_id", old) == 0
    assert _count(engine, "user_consents", "user_id", old) == 0
    for kept in (recent_login, recent_save, new):
        assert _count(engine, "accounts", "id", kept) == 1
        assert _count(engine, "user_consents", "user_id", kept) == 1


def test_una_cuenta_de_menos_de_dos_anos_no_se_toca():
    engine = _engine()
    account_id = _account(engine, "casi@example.com", 729)
    assert acc.purge_inactive_accounts(engine) == 0
    assert _count(engine, "accounts", "id", account_id) == 1


def test_el_informe_lleva_un_resumen_en_lectura_facil():
    from backend.deterministic_report import generate_deterministic_report

    games = {"softSkills": [{"skill": "Empatía", "score": 90}, {"skill": "Liderazgo", "score": 20}]}
    report = generate_deterministic_report(None, games, {"areas": ["Almacén"]}, 55, "Ana")
    blocks = {b["titulo"]: b["frases"] for b in report["en_pocas_palabras"]}
    assert blocks["Lo que se te da bien"] == ["Empatía. Entender y ayudar a otras personas."]
    assert blocks["Lo que puedes practicar"] == ["Liderazgo. Organizar a un grupo."]
    assert "Busca 2 ofertas de trabajo de almacén." in blocks["Qué puedes hacer esta semana"]
    # Frases cortas: ninguna pasa de 15 palabras.
    assert all(len(line.split()) <= 15 for lines in blocks.values() for line in lines)


def test_el_resumen_facil_sale_en_el_pdf():
    from io import BytesIO

    from pypdf import PdfReader

    from backend.deterministic_report import generate_deterministic_report
    from backend.pdf_builder import build_report_pdf

    games = {"softSkills": [{"skill": "Empatía", "score": 90}]}
    report = generate_deterministic_report(None, games, {"areas": ["Almacén"]}, 90, "Ana")
    texto = " ".join(page.extract_text() for page in PdfReader(BytesIO(build_report_pdf(report, "Ana"))).pages)
    assert "En pocas palabras" in texto
    assert "Este informe no es un examen." in texto


def test_un_codigo_acertado_no_obliga_a_esperar_para_pedir_otro():
    import pytest

    engine = _engine()
    account_id = _account(engine, "ana@example.com", 1)
    key = acc.contact_key_for("ana@example.com")
    code = acc.create_login_code(engine, account_id, key, "email", "203.0.113.1")
    with pytest.raises(acc.RateLimitError):
        acc.create_login_code(engine, account_id, key, "email", "203.0.113.1")
    row = acc.check_code(engine, key, code)
    assert row and acc.consume_code(engine, row["id"])
    assert acc.create_login_code(engine, account_id, key, "email", "203.0.113.1")
