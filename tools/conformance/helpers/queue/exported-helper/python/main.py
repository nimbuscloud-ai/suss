from celery import Celery

__all__ = ["orders", "publish"]

celery_app = Celery("shop", broker="memory://")


def publish(queue: str) -> None:
    celery_app.send_task(queue, kwargs={"ok": True})


def orders() -> None:
    publish("orders")
