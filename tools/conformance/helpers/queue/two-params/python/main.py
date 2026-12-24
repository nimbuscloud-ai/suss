from celery import Celery

celery_app = Celery("shop", broker="memory://")


def publish(domain: str, action: str) -> None:
    celery_app.send_task(f"{domain}-{action}", kwargs={"ok": True})


def create_order() -> None:
    publish("orders", "create")


def delete_user() -> None:
    publish("users", "delete")
