import httpx

BASE = "http://127.0.0.1:18765"


def orders(given: str | None = None):
    path = "/orders"
    if given:
        path = given
    return httpx.get(f"{BASE}{path}")
