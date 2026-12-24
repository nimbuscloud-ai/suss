import httpx

BASE = "http://127.0.0.1:18765"


def load(path: str = "/items"):
    return httpx.get(f"{BASE}{path}")


def default_items():
    return load()


def orders():
    return load("/orders")
