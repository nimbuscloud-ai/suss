from celery import Celery, Task
from celery.exceptions import Ignore

celery_app = Celery("rates", broker="memory://")


class Busy(Exception):
    pass


class Broken(Exception):
    pass


class TooLate(Exception):
    pass


class Unavailable(Exception):
    pass


class Closed(Unavailable):
    pass


# Busy is tried three times. Broken has no rule, so it fails the first time.
@celery_app.task(name="rates.fetch", autoretry_for=(Busy,), max_retries=2, default_retry_delay=0)
def fetch_rates(bank: str) -> None:
    if bank == "busy":
        raise Busy
    if bank == "broken":
        raise Broken


# Ignore isn't an error for Celery, and the task doesn't count as failed.
@celery_app.task(name="rates.remove")
def remove_rates(bank: str) -> None:
    if bank == "gone":
        raise Ignore


# Celery calls on_failure after the third try, and the task still fails.
class TellWhenLate(Task):
    def on_failure(self, exc, task_id, args, kwargs, einfo):
        rates_late.delay(args[0])


@celery_app.task(
    name="rates.send",
    base=TellWhenLate,
    autoretry_for=(Busy,),
    max_retries=2,
    default_retry_delay=0,
)
def send_rates(bank: str) -> None:
    if bank == "busy":
        raise Busy


@celery_app.task(name="rates.late")
def rates_late(bank: str) -> None:
    return None


# It returns early, raises, or sends another task.
@celery_app.task(name="rates.remind")
def remind_rates(bank: str, days: int | None) -> None:
    if days is None:
        return
    if days > 5:
        raise TooLate

    rates_late.delay(bank)


# Closed is an Unavailable too, and the second rule takes it out again.
@celery_app.task(
    name="rates.compare",
    autoretry_for=(Unavailable,),
    dont_autoretry_for=(Closed,),
    max_retries=2,
    default_retry_delay=0,
)
def compare_rates(bank: str) -> None:
    if bank == "closed":
        raise Closed
    if bank == "unavailable":
        raise Unavailable
