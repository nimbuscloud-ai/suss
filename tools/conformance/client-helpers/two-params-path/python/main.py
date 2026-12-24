import httpx

BASE = "http://127.0.0.1:18765"


def load(resource: str, item_id: str):
    return httpx.get(f"{BASE}/{resource}/{item_id}")


def order():
    return load("orders", "42")


def user():
    return load("users", "7")
