import httpx

BASE = "http://127.0.0.1:18765"


def send_get(path: str):
    return httpx.get(f"{BASE}{path}")


def api_get(path: str):
    return send_get(f"/api{path}")


def orders():
    return api_get("/orders")


def users():
    return api_get("/users")
