from celery import Celery

celery_app = Celery("shop", broker="memory://")


def publish(queue: str, body: dict) -> None:
    celery_app.send_task(queue, kwargs=body)


def enqueue_order() -> None:
    publish("orders", {"orderId": "o-1", "total": 42})


def enqueue_user() -> None:
    publish("users", {"userId": "u-1", "active": True})
