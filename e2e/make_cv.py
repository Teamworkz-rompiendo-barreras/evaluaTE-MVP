"""Genera el CV de prueba (e2e/cv-prueba.pdf) que suben las pruebas en navegador.

    python e2e/make_cv.py
"""
from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

LINES = [
    "Ana Prueba",
    "ana.prueba@example.com  612 345 678",
    "",
    "EXPERIENCIA",
    "Auxiliar administrativa. Gestoria Ejemplo, Irun. 2019-2023",
    "Atencion telefonica, archivo de documentos y facturacion con Excel.",
    "Dependienta. Tienda Ejemplo. 2016-2019",
    "",
    "FORMACION",
    "Grado medio en Gestion Administrativa. 2014-2016",
    "",
    "IDIOMAS",
    "Castellano nativo. Euskera B1. Ingles A2",
    "",
    "COMPETENCIAS",
    "Word, Excel, correo electronico, trabajo en equipo, organizacion",
]


def main() -> None:
    target = Path(__file__).resolve().parent / "cv-prueba.pdf"
    pdf = canvas.Canvas(str(target), pagesize=A4)
    y = 800
    for line in LINES:
        pdf.drawString(60, y, line)
        y -= 22
    pdf.save()
    print(target)


if __name__ == "__main__":
    main()
