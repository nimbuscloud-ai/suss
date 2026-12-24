from celery import Celery

celery_app = Celery("shop", broker="memory://")


def raw_publish(queue: str) -> None:
    celery_app.send_task(queue, kwargs={"ok": True})


def app_publish(name: str) -> None:
    raw_publish(f"app-{name}")


def orders() -> None:
    app_publish("orders")


def users() -> None:
    app_publish("users")
