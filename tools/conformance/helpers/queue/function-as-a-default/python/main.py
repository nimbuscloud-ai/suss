from celery import Celery

celery_app = Celery("shop", broker="memory://")


def plain(queue: str) -> None:
    celery_app.send_task(queue, kwargs={"ok": True})


def prefixed(queue: str) -> None:
    celery_app.send_task(f"v2-{queue}", kwargs={"ok": True})


def with_default(queue: str, fn=plain) -> None:
    fn(queue)


def orders() -> None:
    with_default("orders")


def users() -> None:
    with_default("users", prefixed)
