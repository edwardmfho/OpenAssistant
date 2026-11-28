"""Render the file formats supported by the chat agent."""

from io import BytesIO
from textwrap import wrap
from typing import Literal

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen.canvas import Canvas

DocumentFormat = Literal["html", "md", "pdf"]


def render_document(format: DocumentFormat, content: str) -> bytes:
    if format != "pdf":
        return content.encode("utf-8")

    buffer = BytesIO()
    pdf = Canvas(buffer, pagesize=A4, pageCompression=1)
    _, height = A4
    top = height - 48
    y = top
    pdf.setFont("Courier", 10)
    for paragraph in content.splitlines():
        for line in wrap(paragraph, width=80, replace_whitespace=False) or [""]:
            if y < 48:
                pdf.showPage()
                pdf.setFont("Courier", 10)
                y = top
            pdf.drawString(48, y, line)
            y -= 14
    pdf.showPage()
    pdf.save()
    return buffer.getvalue()
