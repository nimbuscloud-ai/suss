from celery import Celery

celery_app = Celery("jobs", broker="memory://")


class OrderConflictError(Exception):
    pass


class UserMissingError(Exception):
    pass


def raise_for(kind: str) -> None:
    if kind == "order":
        raise OrderConflictError("order conflict")
    raise UserMissingError("user missing")


@celery_app.task(name="jobs.process_orders")
def process_orders(fail: bool = False) -> None:
    if fail:
        raise_for("order")


@celery_app.task(name="jobs.process_users")
def process_users(fail: bool = False) -> None:
    if fail:
        raise_for("user")
