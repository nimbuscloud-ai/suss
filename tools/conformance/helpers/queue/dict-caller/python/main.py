from celery import Celery

celery_app = Celery("shop", broker="memory://")


def publish(queue: str) -> None:
    celery_app.send_task(queue, kwargs={"ok": True})


def skip(queue: str) -> None:
    return None


ACTIONS = {"publish": publish, "skip": skip}


def orders() -> None:
    publish("orders")


def users(action: str) -> None:
    ACTIONS[action]("users")
