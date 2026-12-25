from werkzeug.exceptions import HTTPException, NotFound


class ConflictError(Exception):
    pass


class SoldOutError(ConflictError):
    pass


class PriceError(Exception):
    pass


class OldPriceError(PriceError):
    pass


class LedgerError(Exception):
    pass


class DeskError(Exception):
    pass


class RetryError(Exception):
    pass


class OrderError(Exception):
    def __init__(self, status: int):
        self.status = status


class LockError(Exception):
    status = 404


class StorageError(Exception):
    def __init__(self, busy: bool):
        self.busy = busy


# werkzeug sends the code of the class.
class GoneError(HTTPException):
    code = 410
    description = "gone"


ERRORS = {"missing": NotFound, "gone": GoneError}


def check(ok: bool, failure: Exception) -> None:
    if not ok:
        raise failure
