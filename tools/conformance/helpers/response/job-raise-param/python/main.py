from celery import Celery

celery_app = Celery("jobs", broker="memory://")


class OrderConflictError(Exception):
    pass


class UserMissingError(Exception):
    pass


def check(ok: bool, failure: Exception) -> None:
    if not ok:
        raise failure


@celery_app.task(name="jobs.process_orders")
def process_orders(fail: bool = False) -> None:
    check(not fail, OrderConflictError("order conflict"))


@celery_app.task(name="jobs.process_users")
def process_users(fail: bool = False) -> None:
    check(not fail, UserMissingError("user missing"))
