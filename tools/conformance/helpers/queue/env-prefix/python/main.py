import os
from celery import Celery

celery_app = Celery("shop", broker="memory://")


def publish(name: str) -> None:
    stage = os.environ["STAGE"]
    celery_app.send_task(f"{stage}-{name}", kwargs={"ok": True})


def orders() -> None:
    publish("orders")


def users() -> None:
    publish("users")
