from celery import Celery

celery_app = Celery("jobs", broker="memory://")


def build_result(kind: str) -> dict[str, object]:
    return {"kind": kind, "ok": True}


@celery_app.task(name="jobs.process_orders")
def process_orders() -> dict[str, object]:
    return build_result("order")


@celery_app.task(name="jobs.process_users")
def process_users() -> dict[str, object]:
    return build_result("user")
