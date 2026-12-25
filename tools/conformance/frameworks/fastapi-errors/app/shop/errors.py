from fastapi import HTTPException


class ConflictError(Exception):
    pass


class SoldOutError(ConflictError):
    pass


class LedgerError(Exception):
    pass


class RetryError(Exception):
    pass


class OrderError(Exception):
    def __init__(self, status_code: int):
        self.status_code = status_code


class LockError(OrderError):
    pass


class StorageError(Exception):
    def __init__(self, busy: bool):
        self.busy = busy


# The status comes from the constructor.
class TooManyOrders(HTTPException):
    def __init__(self):
        super().__init__(status_code=429, detail="too many orders")


class GoneError(HTTPException):
    def __init__(self):
        super().__init__(status_code=410)


ERRORS = {"many": TooManyOrders, "gone": GoneError}


def check(ok: bool, failure: Exception) -> None:
    if not ok:
        raise failure
