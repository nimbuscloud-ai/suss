import httpx

BASE = "http://127.0.0.1:18765"


def load(opts: dict[str, str]):
    return httpx.get(f'{BASE}{opts["path"]}')


def orders():
    return load({"path": "/orders"})


def users():
    return load({"path": "/users"})
