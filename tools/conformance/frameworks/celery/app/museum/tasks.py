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


@celery_app.task(name="museum.weigh_pass")
def weigh_pass(pass_id: str) -> dict:
    return {"pass_id": pass_id, "grams": 12}


@celery_app.task(name="museum.label_pass")
def label_pass(weighed: dict) -> str:
    return f"{weighed['pass_id']}: {weighed['grams']} g"


# Tasks with this base are paused: delay and apply_async send nothing.
class PausedTask(Task):
    def apply_async(self, *args, **kwargs):
        return None


@celery_app.task(name="museum.count_pass", base=PausedTask)
def count_pass(pass_id: str) -> dict:
    return {"pass_id": pass_id}


class ArchiveExhibitTask(Task):
    name = "museum.archive_exhibit"

    def run(self, exhibit_id: str) -> dict:
        return {"exhibit_id": exhibit_id}


archive_exhibit = celery_app.register_task(ArchiveExhibitTask())
