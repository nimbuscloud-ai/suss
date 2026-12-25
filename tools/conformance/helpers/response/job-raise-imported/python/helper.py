class OrderConflictError(Exception):
    pass


class UserMissingError(Exception):
    pass


def raise_for(kind: str) -> None:
    if kind == "order":
        raise OrderConflictError("order conflict")
    raise UserMissingError("user missing")
