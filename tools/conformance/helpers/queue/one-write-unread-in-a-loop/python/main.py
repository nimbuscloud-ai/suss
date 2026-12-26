from celery import Celery

celery_app = Celery("shop", broker="memory://")


def orders(given: list[str] | None = None) -> None:
    queue = "orders"
    for next_queue in given or []:
        queue = next_queue
    celery_app.send_task(queue, kwargs={"ok": True})
