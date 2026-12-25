from concurrent.futures import ThreadPoolExecutor

from celery import Celery

celery_app = Celery("shop", broker="memory://")

pool = ThreadPoolExecutor(max_workers=2)


def publish(queue: str) -> None:
    celery_app.send_task(queue, kwargs={"ok": True})


def orders() -> None:
    publish("orders")


def users() -> None:
    pool.submit(publish, "users").result()
