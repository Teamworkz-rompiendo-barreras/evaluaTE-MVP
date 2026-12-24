# backend/pdf_tags.py
"""
Etiquetado del PDF (árbol de estructura) para lectores de pantalla.

ReportLab no genera PDF etiquetado, así que se hace en tres pasos:

1. `build_tree` recorre la maquetación ya montada y crea el árbol
   (encabezados, párrafos, listas, tablas) en orden de lectura.
2. Al dibujar, cada párrafo se envuelve en contenido marcado (MCID) y todo
   lo demás (fondos, bordes, pie de página) queda como artefacto.
3. `write_structure` añade con pypdf el árbol, el idioma, el título visible
   y los metadatos XMP.

Los metadatos declaran PDF/UA-1 (pdfuaid:part), validado con veraPDF
1.30.4. Si se cambia la maquetación hay que volver a validarlo.
"""
from contextlib import contextmanager
from copy import copy
from io import BytesIO
from xml.sax.saxutils import escape

from pypdf import PdfReader, PdfWriter
from pypdf.generic import (
    ArrayObject, BooleanObject, DecodedStreamObject, DictionaryObject, NameObject, NumberObject, TextStringObject,
)
from reportlab import rl_config
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import Flowable, KeepTogether, Paragraph, Table

LANG = "es-ES"


class Node:
    """Elemento del árbol. `kids` mezcla nodos y marcas (página, MCID)."""

    def __init__(self, tag: str, attributes=None):
        self.tag, self.attributes, self.kids = tag, attributes, []

    def add(self, tag: str, attributes=None) -> "Node":
        child = Node(tag, attributes)
        self.kids.append(child)
        return child


class Tree:
    def __init__(self):
        self.root = Node("Document")
        self.pages = {}  # índice de página -> nodo de cada MCID


# ── Contenido marcado ────────────────────────────────────────────────

def open_artifact(canvas) -> None:
    """A partir de aquí, lo que se dibuje es decoración."""
    canvas._code.append("/Artifact BMC")
    canvas._artifact_open = True


def _close_artifact(canvas) -> bool:
    was_open = getattr(canvas, "_artifact_open", False)
    if was_open:
        canvas._code.append("EMC")
        canvas._artifact_open = False
    return was_open


@contextmanager
def pagination_artifact(canvas):
    canvas._code.append("/Artifact <</Type /Pagination /Subtype /Footer>> BDC")
    yield
    canvas._code.append("EMC")


@contextmanager
def _marked(canvas, tree: Tree, node: Node):
    reopen = _close_artifact(canvas)
    page = canvas.getPageNumber() - 1
    mcids = tree.pages.setdefault(page, [])
    node.kids.append((page, len(mcids)))
    canvas._code.append(f"/{node.tag} <</MCID {len(mcids)}>> BDC")
    mcids.append(node)
    yield
    canvas._code.append("EMC")
    if reopen:
        open_artifact(canvas)


class TaggedCanvas(Canvas):
    def showPage(self):
        _close_artifact(self)
        super().showPage()


class TaggedParagraph(Paragraph):
    """Párrafo que sabe qué es: `role` es P, H1…H6 o LI (elemento de lista).

    La viñeta se dibuja aquí, y no con `bulletText` de ReportLab, para
    marcarla como etiqueta (Lbl) separada del texto (LBody).
    """

    role = "P"
    bullet = None
    _tree = _node = _label = None

    def draw(self):
        if self._node is None:
            if self.bullet:
                self._draw_bullet()
            return self._draw_text()
        if self._label is not None:
            with _marked(self.canv, self._tree, self._label):
                self._draw_bullet()
        with _marked(self.canv, self._tree, self._node):
            self._draw_text()

    def _draw_text(self):
        """ReportLab no escribe el espacio entre una línea y la siguiente, y
        un lector de pantalla juntaría las dos palabras. Se añade solo para
        dibujar: es invisible y no cambia la maquetación."""
        original = self.blPara
        spaced = copy(original)
        spaced.lines = [_with_space(line, original.kind) for line in original.lines]
        self.blPara = spaced
        try:
            super().draw()
        finally:
            self.blPara = original

    def _draw_bullet(self):
        style, canvas = self.style, self.canv
        drop = style.fontSize if rl_config.paraFontSizeHeightOffset else getattr(
            self.blPara, "ascent", style.fontSize)
        canvas.saveState()
        canvas.setFont(style.bulletFontName, style.bulletFontSize)
        canvas.setFillColor(style.textColor)
        canvas.drawString(style.bulletIndent, self.height - drop, self.bullet)
        canvas.restoreState()

    def split(self, availWidth, availHeight):
        """Al pasar de página, los dos trozos siguen siendo el mismo elemento."""
        parts = super().split(availWidth, availHeight)
        if len(parts) > 1:
            for index, part in enumerate(parts):
                part.role, part._tree, part._node = self.role, self._tree, self._node
                part.bullet = self.bullet if index == 0 else None
                part._label = self._label if index == 0 else None
        return parts


def _with_space(line, kind: int):
    """Copia de una línea ya compuesta con un espacio al final."""
    if kind == 0:  # (hueco sobrante, palabras)
        extra, words = line
        return (extra, words[:-1] + [words[-1] + " "]) if words else line
    if not line.words:
        return line
    last = copy(line.words[-1])
    last.text += " "
    result = copy(line)
    result.words = line.words[:-1] + [last]
    return result


class TaggedFigure(Flowable):
    """Gráfico con texto alternativo: el lector de pantalla lee `alt`."""

    _tree = _node = None

    def __init__(self, width: float, height: float, paint, alt: str):
        super().__init__()
        self.width, self.height, self.paint, self.alt = width, height, paint, alt

    def wrap(self, available_width, available_height):
        return self.width, self.height

    def draw(self):
        if self._node is None:
            return self.paint(self.canv)
        with _marked(self.canv, self._tree, self._node):
            self.canv.saveState()
            self.paint(self.canv)
            self.canv.restoreState()


# ── Árbol a partir de la maquetación ─────────────────────────────────

def _flowables(cell) -> list:
    return list(cell) if isinstance(cell, (list, tuple)) else [cell]


def build_tree(story: list) -> Tree:
    """Crea el árbol siguiendo el orden de la maquetación.

    Las tablas pueden llevar `tag_kind`: «data» (tabla de datos, con la
    primera fila de cabecera) o «list» (rejilla que es una lista). Sin él
    son solo maquetación y se lee su contenido, fila a fila.
    """
    tree = Tree()
    lists = set()  # listas de viñetas, para agrupar las consecutivas

    def paragraph(item: TaggedParagraph, parent: Node) -> None:
        if not item.getPlainText().strip():
            return
        item._tree = tree
        if item.role == "LI":
            last = parent.kids[-1] if parent.kids else None
            if last not in lists:
                last = parent.add("L", {"O": "List", "ListNumbering": "Disc"})
                lists.add(last)
            entry = last.add("LI")
            item._label = entry.add("Lbl")
            item._node = entry.add("LBody")
        else:
            item._node = parent.add(item.role)

    def walk(items: list, parent: Node) -> None:
        for item in items:
            if isinstance(item, TaggedParagraph):
                paragraph(item, parent)
            elif isinstance(item, KeepTogether):
                walk(item._content, parent)
            elif isinstance(item, Table):
                table(item, parent)
            elif isinstance(item, TaggedFigure):
                item._tree = tree
                item._node = parent.add("Figure")
                item._node.alt = item.alt

    def table(item: Table, parent: Node) -> None:
        kind = getattr(item, "tag_kind", None)
        if kind == "data":
            node = parent.add("Table")
            for number, row in enumerate(item._cellvalues):
                tr = node.add("TR")
                for cell in row:
                    attributes = {"O": "Table", "Scope": "Column"} if number == 0 else None
                    walk(_flowables(cell), tr.add("TH" if number == 0 else "TD", attributes))
        elif kind == "list":
            node = parent.add("L", {"O": "List", "ListNumbering": "None"})
            for row in item._cellvalues:
                for cell in row:
                    if isinstance(cell, TaggedParagraph):
                        walk([cell], node.add("LI").add("LBody"))
        else:
            for row in item._cellvalues:
                for cell in row:
                    walk(_flowables(cell), parent)

    walk(story, tree.root)
    return tree


# ── Escritura en el PDF ──────────────────────────────────────────────

def _xmp(title: str, author: str, subject: str) -> bytes:
    return f"""<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/">
   <pdfuaid:part>1</pdfuaid:part>
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">{escape(title)}</rdf:li></rdf:Alt></dc:title>
   <dc:creator><rdf:Seq><rdf:li>{escape(author)}</rdf:li></rdf:Seq></dc:creator>
   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">{escape(subject)}</rdf:li></rdf:Alt></dc:description>
   <dc:language><rdf:Bag><rdf:li>{LANG}</rdf:li></rdf:Bag></dc:language>
   <xmp:CreatorTool>EvalúaTE</xmp:CreatorTool>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>""".encode("utf-8")


def _dictionary(**entries) -> DictionaryObject:
    return DictionaryObject({NameObject(f"/{key}"): value for key, value in entries.items()})


def write_structure(pdf: bytes, tree: Tree, title: str, author: str, subject: str) -> bytes:
    writer = PdfWriter(clone_from=PdfReader(BytesIO(pdf)))
    writer.pdf_header = "%PDF-1.7"
    pages = [page.indirect_reference for page in writer.pages]

    struct_root = _dictionary(Type=NameObject("/StructTreeRoot"))
    root_ref = writer._add_object(struct_root)
    refs = {}

    def element(node: Node, parent_ref):
        obj = _dictionary(Type=NameObject("/StructElem"), S=NameObject(f"/{node.tag}"), P=parent_ref)
        ref = writer._add_object(obj)
        refs[node] = ref
        kids = ArrayObject()
        for kid in node.kids:
            if isinstance(kid, Node):
                child = element(kid, ref)
                if child is not None:
                    kids.append(child)
            else:
                page, mcid = kid
                kids.append(_dictionary(Type=NameObject("/MCR"), Pg=pages[page], MCID=NumberObject(mcid)))
        if not kids:  # nada dibujado: no dejar elementos vacíos
            return None
        obj[NameObject("/K")] = kids
        if getattr(node, "alt", None):
            obj[NameObject("/Alt")] = TextStringObject(node.alt)
        if node.attributes:
            obj[NameObject("/A")] = _dictionary(**{
                key: NameObject(f"/{value}") for key, value in node.attributes.items()})
        return ref

    document = element(tree.root, root_ref)
    numbers = ArrayObject()
    for index, page in enumerate(writer.pages):
        page[NameObject("/StructParents")] = NumberObject(index)
        page[NameObject("/Tabs")] = NameObject("/S")
        numbers.append(NumberObject(index))
        numbers.append(writer._add_object(ArrayObject(refs[node] for node in tree.pages.get(index, []))))
    struct_root[NameObject("/K")] = ArrayObject([document] if document is not None else [])
    struct_root[NameObject("/ParentTree")] = writer._add_object(_dictionary(Nums=numbers))
    struct_root[NameObject("/ParentTreeNextKey")] = NumberObject(len(pages))

    metadata = DecodedStreamObject()
    metadata.set_data(_xmp(title, author, subject))
    metadata[NameObject("/Type")] = NameObject("/Metadata")
    metadata[NameObject("/Subtype")] = NameObject("/XML")

    catalog = writer._root_object
    catalog[NameObject("/StructTreeRoot")] = root_ref
    catalog[NameObject("/MarkInfo")] = _dictionary(Marked=BooleanObject(True))
    catalog[NameObject("/Lang")] = TextStringObject(LANG)
    catalog[NameObject("/ViewerPreferences")] = _dictionary(DisplayDocTitle=BooleanObject(True))
    catalog[NameObject("/Metadata")] = writer._add_object(metadata)

    out = BytesIO()
    writer.write(out)
    return out.getvalue()
