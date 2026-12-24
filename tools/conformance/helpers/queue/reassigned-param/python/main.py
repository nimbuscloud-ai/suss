from celery import Celery

celery_app = Celery("shop", broker="memory://")


def publish(queue: str) -> None:
    queue = f"app-{queue}"
    celery_app.send_task(queue, kwargs={"ok": True})


def orders() -> None:
    publish("orders")


def users() -> None:
    publish("users")
