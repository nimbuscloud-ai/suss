import httpx

BASE = "http://127.0.0.1:18765"


def orders(given: list[str] | None = None):
    path = "/orders"
    for next_path in given or []:
        path = next_path
    return httpx.get(f"{BASE}{path}")
