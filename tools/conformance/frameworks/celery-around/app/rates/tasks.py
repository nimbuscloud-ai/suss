from celery import Celery, Task


class UnknownBank(Exception):
    pass


# Leaves out every task about a closed bank, because it doesn't call the task.
class OpenBanks(Task):
    def __call__(self, bank):
        if bank == "closed":
            return None
        return super().__call__(bank)


# The app gives every task the class OpenBanks.
celery_app = Celery("rates", broker="memory://", task_cls=OpenBanks)


# Only the task with this base checks the bank. The base takes the place of
# OpenBanks, so that task does run for a closed bank.
class KnownBanks(Task):
    def __call__(self, bank):
        if bank not in ("open", "closed"):
            raise UnknownBank
        return super().__call__(bank)


@celery_app.task(name="rates.fetch")
def fetch_rates(bank: str) -> None:
    show_rates.delay(bank)


@celery_app.task(name="rates.show")
def show_rates(bank: str) -> None:
    return None


@celery_app.task(name="rates.compare", base=KnownBanks)
def compare_rates(bank: str) -> None:
    show_rates.delay(bank)
