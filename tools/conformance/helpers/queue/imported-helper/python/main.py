from helper import publish


def orders() -> None:
    publish("orders")


def users() -> None:
    publish("users")
