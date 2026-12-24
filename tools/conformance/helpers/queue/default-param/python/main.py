from celery import Celery

celery_app = Celery("shop", broker="memory://")


def publish(queue: str = "orders") -> None:
    celery_app.send_task(queue, kwargs={"ok": True})


def default_orders() -> None:
    publish()


def users() -> None:
    publish("users")
