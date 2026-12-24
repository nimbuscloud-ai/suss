from celery import chain
from fastapi import FastAPI

from museum.tasks import (
    audit_pass,
    count_pass,
    issue_pass,
    label_pass,
    send_notice,
    weigh_pass,
)
from museum.worker import celery_app

app = FastAPI()


@app.post("/passes/issue")
def enqueue_pass(pass_id: str, visitor: str) -> dict:
    issue_pass.delay(pass_id, visitor)
    return {"queued": True}


@app.post("/passes/priority")
def enqueue_priority(pass_id: str, visitor: str) -> dict:
    issue_pass.apply_async(args=(pass_id, visitor), queue="priority")
    return {"queued": True}


@app.post("/passes/notice")
def enqueue_notice(pass_id: str, channel: str) -> dict:
    send_notice.delay(pass_id, channel)
    return {"queued": True}


@app.post("/passes/audit")
def enqueue_audit(pass_id: str) -> dict:
    celery_app.send_task("museum.audit_pass", args=[pass_id])
    return {"queued": True}


@app.post("/passes/signature")
def enqueue_signature(pass_id: str, visitor: str) -> dict:
    issue_pass.s(pass_id, visitor).apply_async()
    return {"queued": True}


# label_pass gets what weigh_pass returns, though its signature is empty here.
@app.post("/passes/label")
def enqueue_label(pass_id: str) -> dict:
    chain(weigh_pass.s(pass_id), label_pass.s()).delay()
    return {"queued": True}


@app.post("/passes/count")
def enqueue_count(pass_id: str) -> dict:
    count_pass.delay(pass_id)
    return {"queued": False}


@app.post("/exhibits/archive")
def enqueue_archive(exhibit_id: str) -> dict:
    celery_app.send_task("museum.archive_exhibit", args=[exhibit_id])
    return {"queued": True}
