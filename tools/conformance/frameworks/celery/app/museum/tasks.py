from celery import Task, shared_task

from museum.worker import celery_app


@celery_app.task(name="museum.issue_pass", queue="passes")
def issue_pass(pass_id: str, visitor: str) -> dict:
    return {"pass_id": pass_id, "visitor": visitor}


@shared_task
def send_notice(pass_id: str, channel: str) -> dict:
    return {"pass_id": pass_id, "channel": channel}


@celery_app.task(name="museum.audit_pass")
def audit_pass(pass_id: str) -> dict:
    return {"pass_id": pass_id}


class ArchiveExhibitTask(Task):
    name = "museum.archive_exhibit"

    def run(self, exhibit_id: str) -> dict:
        return {"exhibit_id": exhibit_id}


archive_exhibit = celery_app.register_task(ArchiveExhibitTask())
