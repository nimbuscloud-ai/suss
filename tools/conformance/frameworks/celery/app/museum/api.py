from fastapi import FastAPI

from museum.tasks import audit_pass, issue_pass, send_notice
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


@app.post("/exhibits/archive")
def enqueue_archive(exhibit_id: str) -> dict:
    celery_app.send_task("museum.archive_exhibit", args=[exhibit_id])
    return {"queued": True}
