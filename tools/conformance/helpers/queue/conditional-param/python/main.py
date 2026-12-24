from celery import Celery

celery_app = Celery("shop", broker="memory://")


def publish(queue: str) -> None:
    celery_app.send_task(queue, kwargs={"ok": True})


def enqueue_item(is_urgent: bool) -> None:
    queue = "standard-orders"
    if is_urgent:
        queue = "urgent-orders"
    publish(queue)
