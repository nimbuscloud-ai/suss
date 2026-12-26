from celery import Celery

celery_app = Celery("shop", broker="memory://")


def orders(ready: bool) -> None:
    queue = None
    if ready:
        queue = "orders"
    if queue:
        celery_app.send_task(queue, kwargs={"ok": True})
