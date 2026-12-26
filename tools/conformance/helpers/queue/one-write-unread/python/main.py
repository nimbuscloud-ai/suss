from celery import Celery

celery_app = Celery("shop", broker="memory://")


def orders(given: str | None = None) -> None:
    queue = "orders"
    if given:
        queue = given
    celery_app.send_task(queue, kwargs={"ok": True})
