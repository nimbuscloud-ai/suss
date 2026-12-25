from celery import Celery
from helper import raise_for

celery_app = Celery("jobs", broker="memory://")


@celery_app.task(name="jobs.process_orders")
def process_orders(fail: bool = False) -> None:
    if fail:
        raise_for("order")


@celery_app.task(name="jobs.process_users")
def process_users(fail: bool = False) -> None:
    if fail:
        raise_for("user")
