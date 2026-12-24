from celery import Celery

celery_app = Celery("shop", broker="memory://")


def publish(queue: str) -> None:
    celery_app.send_task(queue, kwargs={"ok": True})


def orders() -> None:
    publish("orders")


def dynamic_send(queue: str) -> None:
    publish(queue)
