from celery import Celery

celery_app = Celery("shop", broker="memory://")


class QueueClient:
    def publish(self, queue: str) -> None:
        celery_app.send_task(queue, kwargs={"ok": True})


client = QueueClient()


def orders() -> None:
    client.publish("orders")


def users() -> None:
    client.publish("users")
