"""Accesibilidad del PDF del informe: árbol de estructura, idioma, título,
artefactos y fuentes incrustadas. No sustituye a un validador PDF/UA."""
from io import BytesIO

from pypdf import PdfReader
from pypdf.generic import ContentStream

from backend.pdf_service import build_report_pdf

LONG = "Texto largo de prueba para obligar a partir el párrafo entre dos páginas. " * 150


def _report():
    return {
        "datos_personales": {"Nombre": "Laura", "Email": "a@example.com", "Ubicacion": "Irun"},
        "resumen_ejecutivo": "Resumen de Laura.",
        "analisis_cv": {
            "resumen": "CV leído.", "valoraciones": {"formato": 4, "claridad": 3},
            "experiencia": ["Dos años en tienda", "Prácticas"], "ats_compatibilidad": 70,
        },
        "perfil_competencias": [
            {"categoria": "Personales", "competencias": [{"nombre": "Constancia", "nivel": "Alta"}]},
            {"categoria": "", "competencias": [{"nombre": "Escucha", "nivel": "Media"}]},
        ],
        "areas_mejora": [{"nombre": "Comunicación", "porque_afecta": LONG,
                          "acciones_concretas": ["Ensayar", LONG]}],
        "plan_accion": {"dias_30": ["Actualizar el CV"]},
        "mensaje_final": "Mucho ánimo.",
    }


def _reader(report=None, name="Laura"):
    return PdfReader(BytesIO(build_report_pdf(report or _report(), name)))


def _walk(element, depth=0):
    yield element, depth
    for kid in element.get("/K", []):
        kid = kid.get_object()
        if kid.get("/Type") == "/StructElem":
            assert kid["/P"].get_object().indirect_reference == element.indirect_reference
            yield from _walk(kid, depth + 1)


def _elements(reader):
    root = reader.trailer["/Root"]["/StructTreeRoot"]
    (document,) = root["/K"]
    return [element for element, _ in _walk(document.get_object())]


def _marked_content(reader):
    """Texto de cada (página, MCID). Falla si algo se pinta sin marcar."""
    paint = {"Tj", "TJ", "'", '"', "f", "F", "f*", "S", "s", "B", "B*", "b", "b*", "Do", "sh"}
    found = {}
    for number, page in enumerate(reader.pages):
        stack = []
        for operands, operator in ContentStream(page.get_contents(), reader).operations:
            op = operator.decode("latin-1")
            if op == "BMC":
                stack.append((str(operands[0]), None))
            elif op == "BDC":
                mcid = operands[1].get("/MCID")
                stack.append((str(operands[0]), mcid))
                if mcid is not None:
                    assert (number, mcid) not in found
                    found[(number, mcid)] = str(operands[0])
            elif op == "EMC":
                stack.pop()
            elif op in paint:
                assert stack, f"página {number + 1}: «{op}» sin marcar"
                assert len(stack) == 1, "marcas anidadas"
        assert not stack, "marcas sin cerrar"
    return found


def test_catalog_declares_language_title_and_tags():
    reader = _reader()
    root = reader.trailer["/Root"]
    assert root["/Lang"] == "es-ES"
    assert root["/MarkInfo"]["/Marked"].value is True
    assert root["/ViewerPreferences"]["/DisplayDocTitle"].value is True
    assert reader.metadata.title == "Informe de empleabilidad de Laura"
    assert reader.xmp_metadata.dc_title["x-default"] == "Informe de empleabilidad de Laura"
    assert "<pdfuaid:part>1</pdfuaid:part>" in root["/Metadata"].get_data().decode("utf-8")
    assert root["/Outlines"]["/Count"] != 0


def test_structure_has_headings_lists_and_table_in_order():
    elements = _elements(_reader())
    tags = [e["/S"][1:] for e in elements]
    for tag in ("H1", "H2", "H3", "H4", "P", "L", "LI", "Lbl", "LBody", "Table", "TR", "TH", "TD"):
        assert tag in tags, tag
    levels = [int(t[1]) for t in tags if t[0] == "H" and t[1:].isdigit()]
    assert levels[0] == 1 and levels.count(1) == 1
    assert all(b - a <= 1 for a, b in zip(levels, levels[1:])), levels
    headers = [e for e in elements if e["/S"] == "/TH"]
    assert len(headers) == 5 and all(h["/A"]["/Scope"] == "/Column" for h in headers)
    assert tags.count("TD") == 5
    assert all(e.get("/K") for e in elements), "hay elementos vacíos"


def test_every_mark_belongs_to_the_tree_and_the_rest_is_artifact():
    reader = _reader()
    assert len(reader.pages) > 2
    marks = _marked_content(reader)
    pages = {page.indirect_reference.idnum: n for n, page in enumerate(reader.pages)}
    in_tree = {}
    split_over_pages = False
    for element in _elements(reader):
        refs = [k for k in (k.get_object() for k in element["/K"]) if k["/Type"] == "/MCR"]
        used = set()
        for ref in refs:
            page = pages[ref.raw_get("/Pg").idnum]
            used.add(page)
            key = (page, ref["/MCID"])
            assert key not in in_tree
            in_tree[key] = element
        split_over_pages |= len(used) > 1
    assert split_over_pages, "el informe de prueba debería partir algún párrafo"
    assert marks == {key: str(element["/S"]) for key, element in in_tree.items()}

    nums = reader.trailer["/Root"]["/StructTreeRoot"]["/ParentTree"]["/Nums"]
    for index, parents in zip(nums[::2], nums[1::2]):
        assert reader.pages[index]["/StructParents"] == index
        assert reader.pages[index]["/Tabs"] == "/S"
        for mcid, parent in enumerate(parents.get_object()):
            assert parent.idnum == in_tree[(index, mcid)].indirect_reference.idnum


def test_all_fonts_are_embedded_and_text_is_extractable():
    for name in ("Laura", "Łukasz Ω Жанна"):
        reader = _reader(name=name)
        for page in reader.pages:
            for font in page["/Resources"]["/Font"].values():
                font = font.get_object()
                descriptor = font["/FontDescriptor"]
                assert any(f"/FontFile{n}" in descriptor for n in ("", 2, 3)), font["/BaseFont"]
                assert "/ToUnicode" in font
        text = "\n".join(p.extract_text() for p in reader.pages)
        assert name in text and "Constancia" in text and "Página 1" in text and "•" in text


def test_minimal_report_is_still_tagged():
    reader = _reader({"mensaje_final": ""})
    _marked_content(reader)
    assert [e["/S"] for e in _elements(reader)].count("/H1") == 1


def test_words_stay_separated_across_line_breaks():
    """El texto marcado, unido sin saltos de línea, no pega palabras."""
    extracted = "".join(p.extract_text() for p in _reader().pages).replace("\n", "")
    for pair in ("Texto largo", "de prueba", "para obligar", "a partir", "el párrafo", "entre dos", "páginas. Texto"):
        assert extracted.count(pair.replace(" ", "")) == 0, pair
    assert "páginas. Texto" in extracted
