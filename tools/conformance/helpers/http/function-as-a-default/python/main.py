import httpx

BASE = "http://127.0.0.1:18765"


def plain(path: str):
    return httpx.get(f"{BASE}{path}")


def prefixed(path: str):
    return httpx.get(f"{BASE}/v2{path}")


def with_default(path: str, fn=plain):
    return fn(path)


def orders():
    return with_default("/orders")


def users():
    return with_default("/users", prefixed)
