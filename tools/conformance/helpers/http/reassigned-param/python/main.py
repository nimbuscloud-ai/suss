import httpx

BASE = "http://127.0.0.1:18765"


def load(path: str):
    path = f"/api{path}"
    return httpx.get(f"{BASE}{path}")


def orders():
    return load("/orders")


def users():
    return load("/users")
