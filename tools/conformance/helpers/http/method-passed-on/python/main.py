import httpx

BASE = "http://127.0.0.1:18765"


def safe(send, path: str):
    try:
        return send(f"{BASE}{path}")
    except httpx.HTTPError:
        return None


def health():
    return httpx.get(f"{BASE}/health")


def orders():
    return safe(httpx.get, "/orders")


def users():
    return safe(httpx.get, "/users")
