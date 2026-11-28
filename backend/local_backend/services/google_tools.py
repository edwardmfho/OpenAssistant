"""Pydantic AI tools for a connected Google Workspace account."""

import base64
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from typing import Annotated
from urllib.parse import quote

from pydantic import Field
from pydantic_ai.toolsets import FunctionToolset

from .google_workspace import GoogleWorkspace, WorkspaceError

GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me"
DOCS = "https://docs.googleapis.com/v1/documents"
SHEETS = "https://sheets.googleapis.com/v4/spreadsheets"
SLIDES = "https://slides.googleapis.com/v1/presentations"
DRIVE = "https://www.googleapis.com/drive/v3/files"
GoogleId = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]+$", max_length=256)]
Cell = str | int | float | bool | None


def encode_mail(to: str, subject: str, body: str) -> dict:
    try:
        message = EmailMessage(policy=policy.SMTP)
        message["To"] = to
        message["Subject"] = subject
        recipients = message["To"]
        if recipients.defects or not recipients.addresses or not all(
            address.username and address.domain for address in recipients.addresses
        ):
            raise ValueError
        message.set_content(body)
    except ValueError:
        raise WorkspaceError("Supply valid recipient email addresses and a single-line subject.") from None
    return {"raw": base64.urlsafe_b64encode(message.as_bytes()).decode()}


def workspace_tools(workspace: GoogleWorkspace, run) -> FunctionToolset:
    tools = FunctionToolset(id="google_workspace")
    generation = workspace.generation

    async def request(method: str, url: str, **kwargs) -> dict:
        return await workspace.request(method, url, generation=generation, **kwargs)

    @tools.tool_plain
    async def gmail_search(query: str, page_token: str | None = None) -> dict:
        """Search Gmail using Gmail search syntax. Use the returned message IDs with gmail_read."""
        params = {"q": query, "maxResults": 10}
        if page_token:
            params["pageToken"] = page_token
        return await request("GET", f"{GMAIL}/messages", params=params)

    @tools.tool_plain
    async def gmail_read(message_id: GoogleId) -> dict:
        """Read an individual Gmail message, including its sender, subject, and plain-text or HTML body."""
        result = await request("GET", f"{GMAIL}/messages/{message_id}", params={"format": "raw"})
        raw = result["raw"]
        message = BytesParser(policy=policy.default).parsebytes(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
        body = message.get_body(preferencelist=("plain", "html"))
        content = body.get_content(errors="replace") if body else ""
        return {
            "id": message_id, "thread_id": result.get("threadId"),
            "headers": {name: str(message.get(name, "")) for name in ("From", "To", "Subject", "Date")},
            "body": content[:12000], "truncated": len(content) > 12000,
        }

    @tools.tool_plain
    async def gmail_create_draft(to: str, subject: str, body: str) -> dict:
        """Save a plain-text Gmail draft for the user to review in Gmail."""
        draft = await request("POST", f"{GMAIL}/drafts", json={"message": encode_mail(to, subject, body)})
        return {"id": draft["id"], "url": "https://mail.google.com/mail/#drafts"}

    if run is not None:
        @tools.tool_plain(sequential=True)
        async def gmail_send(to: str, subject: str, body: str) -> dict:
            """Send a short plain-text email after in-chat confirmation. Use a draft for longer messages."""
            raw = encode_mail(to, subject, body)
            # The existing form supports eight rows of 80 UTF-16 units each.
            if run.form_shown:
                return {"status": "Use a new chat turn to confirm sending."}
            if any(len(value.encode("utf-16-le")) > limit * 2
                   for value, limit in ((to, 80), (subject, 80), (body, 240))) or "\r" in body:
                return {"status": "This email exceeds the confirmation form limits. Create a draft instead."}
            rows = [("To", to), ("Subject", subject or "(empty)")]
            # Forty Unicode code points always fit within an 80-unit renderer row.
            rows.extend(("Body", body[i:i + 40]) for i in range(0, len(body), 40))
            answer = await run.ask("Send this email?", "Type SEND to confirm", rows)
            run.state("running")
            if answer.strip() != "SEND":
                return {"status": "Sending declined."}
            sent = await request("POST", f"{GMAIL}/messages/send", json=raw)
            return {"id": sent["id"], "status": "sent"}

    @tools.tool_plain
    async def google_drive_list(page_token: str | None = None) -> dict:
        """List Google Drive files available to OpenAssistant, including files it created."""
        params = {"q": "trashed = false", "fields": "nextPageToken,files(id,name,mimeType,webViewLink)", "pageSize": 50}
        if page_token:
            params["pageToken"] = page_token
        return await request("GET", DRIVE, params=params)

    async def populate(file: dict, method: str, url: str, **kwargs) -> dict:
        try:
            await request(method, url, **kwargs)
        except WorkspaceError as exc:
            return {**file, "content_update_error": str(exc)}
        return file

    @tools.tool_plain
    async def google_doc_create(title: str, text: str = "") -> dict:
        """Create a Google Doc with optional plain-text content and return its link."""
        document = await request("POST", DOCS, json={"title": title})
        doc_id = document["documentId"]
        file = {"id": doc_id, "url": f"https://docs.google.com/document/d/{doc_id}/edit"}
        if text:
            return await populate(file, "POST", f"{DOCS}/{doc_id}:batchUpdate", json={
                "requests": [{"insertText": {"location": {"index": 1}, "text": text}}],
            })
        return file

    @tools.tool_plain
    async def google_sheet_create(title: str, rows: list[list[Cell]] | None = None) -> dict:
        """Create a Google Sheet and optionally fill its first tab with rows of literal values."""
        sheet = await request("POST", SHEETS, json={
            "properties": {"title": title}, "sheets": [{"properties": {"title": "Sheet1"}}],
        })
        sheet_id = sheet["spreadsheetId"]
        file = {"id": sheet_id, "url": sheet["spreadsheetUrl"]}
        if rows:
            return await populate(file, "PUT", f"{SHEETS}/{sheet_id}/values/{quote('Sheet1!A1', safe='')}",
                                  params={"valueInputOption": "RAW"}, json={"values": rows})
        return file

    @tools.tool_plain
    async def google_slides_create(title: str, slides: list[tuple[str, str]] | None = None) -> dict:
        """Create a Google Slides presentation. Each slide is a pair of title and body text."""
        presentation = await request("POST", SLIDES, json={"title": title})
        presentation_id = presentation["presentationId"]
        file = {"id": presentation_id, "url": f"https://docs.google.com/presentation/d/{presentation_id}/edit"}
        requests = []
        for index, (heading, body) in enumerate(slides or []):
            slide_id, title_id, body_id = (f"{prefix}_{index}" for prefix in ("slide", "title", "body"))
            requests.append({"createSlide": {
                "objectId": slide_id, "slideLayoutReference": {"predefinedLayout": "TITLE_AND_BODY"},
                "placeholderIdMappings": [
                    {"layoutPlaceholder": {"type": "TITLE"}, "objectId": title_id},
                    {"layoutPlaceholder": {"type": "BODY"}, "objectId": body_id},
                ],
            }})
            for object_id, text in ((title_id, heading), (body_id, body)):
                if text:
                    requests.append({"insertText": {"objectId": object_id, "text": text}})
        if requests:
            return await populate(file, "POST", f"{SLIDES}/{presentation_id}:batchUpdate", json={"requests": requests})
        return file

    return tools
