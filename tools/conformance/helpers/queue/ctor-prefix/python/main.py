from celery import Celery

celery_app = Celery("shop", broker="memory://")


class QueueClient:
    def __init__(self, prefix: str) -> None:
        self.prefix = prefix

    def publish(self, name: str) -> None:
        celery_app.send_task(f"{self.prefix}{name}", kwargs={"ok": True})


client = QueueClient("app-")


def orders() -> None:
    client.publish("orders")


def users() -> None:
    client.publish("users")
