from celery import Celery

celery_app = Celery("shop", broker="memory://")


def publish(options: dict[str, str]) -> None:
    celery_app.send_task(options["queue"], kwargs={"ok": True})


def orders() -> None:
    publish({"queue": "orders"})


def users() -> None:
    publish({"queue": "users"})
