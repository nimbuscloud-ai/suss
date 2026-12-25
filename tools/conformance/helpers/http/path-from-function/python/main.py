from collections.abc import Callable

import httpx

BASE = "http://127.0.0.1:18765"


def load(path: Callable[[], str]):
    return httpx.get(f"{BASE}{path()}")


def orders():
    return load(lambda: "/orders")


def users():
    return load(lambda: "/users")
