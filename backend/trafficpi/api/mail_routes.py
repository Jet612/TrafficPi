"""The daily email's endpoints: the card in Settings, the key, tests, the preview.

Every one needs the login, changes are subject to the same-origin check as every other,
and bodies to the same size limit. The provider's key is write-only: it is stored in a file of its
own (``mail.key``), and no answer, error or log line ever holds it. The blocking work (the database,
and above all a test mail's call to the provider) runs in the thread pool, as the endpoints are
plain ``def``s.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import TYPE_CHECKING, Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from fastapi.responses import JSONResponse

from trafficpi.api.schemas import (
    MailAddressBody,
    MailKeyBody,
    MailPreview,
    MailRecipientOut,
    MailScheduleBody,
    MailSendOut,
    MailState,
    MailTestResult,
)
from trafficpi.api.settings import ApiSettings
from trafficpi.core.clock import resolve_timezone
from trafficpi.db.mail_store import MailLimitReached
from trafficpi.mail.mailer import FileMailer, Mailer, ResendMailer
from trafficpi.mail.service import MailNotReady, TooManyTests
from trafficpi.mail.settings import (
    MAX_RECIPIENTS,
    MailSchedule,
    clean_address,
    clean_key,
    clear_key,
    read_key,
    write_key,
)

if TYPE_CHECKING:
    from trafficpi.api.app import ApiContext

log = logging.getLogger("trafficpi.api")

RECENT_MAILS = 7  # how many scheduled mails the state lists

RecipientId = Annotated[int, Path(ge=0, le=2**63 - 1)]  # what SQLite can look up


def make_mailer(settings: ApiSettings) -> Mailer:
    """The sender the settings call for: Resend, or the folder (``--mail-transport file``)."""
    if settings.mail_transport == "file":
        return FileMailer(settings.outbox_path)
    return ResendMailer(settings.mail_key_path)


def _state(ctx: ApiContext) -> MailState:
    """Everything about the daily email at once, which is what all changes to it answer with."""
    status = ctx.mail_service.status()
    schedule = ctx.mail.get_schedule()
    return MailState(
        schedule=MailScheduleBody(
            enabled=schedule.enabled,
            time=schedule.time,
            days=list(schedule.days),
            sender_name=schedule.sender_name,
            sender_address=schedule.sender_address,
            link_url=schedule.link_url,
        ),
        recipients=[
            MailRecipientOut.model_validate(r, from_attributes=True) for r in ctx.mail.recipients()
        ],
        key_set=read_key(ctx.settings.mail_key_path) is not None,
        transport="file" if ctx.settings.mail_transport == "file" else "resend",
        ready=status.ready,
        problems=status.problems,
        next_at=status.next_at,
        timezone=str(resolve_timezone(ctx.store.get_setting("timezone"))),
        recent=[
            MailSendOut.model_validate(s, from_attributes=True)
            for s in ctx.mail.sends(RECENT_MAILS)
        ],
        max_recipients=MAX_RECIPIENTS,
    )


def build_router(
    get_ctx: Callable[[Request], ApiContext], require_user: Callable[..., str]
) -> APIRouter:
    """The endpoints under ``/api/mail``, for those who are logged in."""
    router = APIRouter(prefix="/api/mail", dependencies=[Depends(require_user)])

    def ctx_of(request: Request) -> ApiContext:
        """The application's context."""
        return get_ctx(request)

    @router.get("", response_model=MailState)
    def get_state(request: Request) -> MailState:
        """The schedule, the recipients, what is missing, and the latest mails."""
        return _state(ctx_of(request))

    @router.put("/schedule", response_model=MailState)
    def put_schedule(body: MailScheduleBody, request: Request) -> MailState:
        """Save the schedule. One that makes no sense is a 422 that says why."""
        ctx = ctx_of(request)
        try:
            schedule = MailSchedule(
                enabled=body.enabled,
                time=body.time,
                days=tuple(body.days),
                sender_name=body.sender_name,
                sender_address=body.sender_address,
                link_url=body.link_url,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        # What is kept is the cleaned form (an address in lower case, no spaces round a name).
        ctx.mail.set_schedule(schedule, ctx.clock.now_ms())
        return _state(ctx)

    @router.post("/recipients", response_model=MailState)
    def add_recipient(body: MailAddressBody, request: Request) -> MailState:
        """Add an address; one that is on the list already stays as it is. A full list is a 409."""
        ctx = ctx_of(request)
        try:
            address = clean_address(body.address)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        try:
            ctx.mail.add_recipient(address, ctx.clock.now_ms())
        except MailLimitReached:
            raise HTTPException(
                status_code=409,
                detail=f"The list is full: at most {MAX_RECIPIENTS} recipients. Remove one first.",
            ) from None
        return _state(ctx)

    @router.delete("/recipients/{recipient_id}", response_model=MailState)
    def remove_recipient(recipient_id: RecipientId, request: Request) -> MailState:
        """Take a recipient off the list; a 404 if there is no such recipient."""
        ctx = ctx_of(request)
        if not ctx.mail.remove_recipient(recipient_id):
            raise HTTPException(status_code=404, detail="no such recipient")
        return _state(ctx)

    @router.post("/recipients/{recipient_id}/test", response_model=MailTestResult)
    def send_test(recipient_id: RecipientId, request: Request) -> MailTestResult | JSONResponse:
        """Send a test mail to one recipient now, and wait for what becomes of it. Tests that come
        too fast are a 429 that says when to try again.
        """
        ctx = ctx_of(request)
        try:
            outcome = ctx.mail_service.send_test(recipient_id)
        except LookupError:
            raise HTTPException(status_code=404, detail="no such recipient") from None
        except MailNotReady as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
        except TooManyTests as exc:
            wait = max(1, round(exc.retry_after_s))
            return JSONResponse(
                {"detail": f"Tests are limited; try again in {wait} s."},
                status_code=429,
                headers={"Retry-After": str(wait)},
            )
        return MailTestResult(ok=outcome.kind == "sent", detail=outcome.detail)

    @router.put("/key", response_model=MailState)
    def put_key(body: MailKeyBody, request: Request) -> MailState:
        """Keep the provider's key. The 422 for what cannot be one never repeats what was sent."""
        ctx = ctx_of(request)
        try:
            key = clean_key(body.key.get_secret_value())
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None  # never the typed text
        write_key(ctx.settings.mail_key_path, key)
        log.info("the email provider's key was set")
        return _state(ctx)

    @router.delete("/key", response_model=MailState)
    def delete_key(request: Request) -> MailState:
        """Forget the provider's key; none is no error."""
        ctx = ctx_of(request)
        clear_key(ctx.settings.mail_key_path)
        log.info("the email provider's key was removed")
        return _state(ctx)

    @router.get("/preview", response_model=MailPreview)
    def preview(request: Request) -> MailPreview:
        """The mail as it would be made now, for the past 24 hours; nothing is sent."""
        digest = ctx_of(request).mail_service.preview()
        return MailPreview(subject=digest.subject, text=digest.text, html=digest.html)

    return router
