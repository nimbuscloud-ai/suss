import httpx

BASE = "http://127.0.0.1:18765"


def load(path: str):
    return httpx.get(f"{BASE}{path}")


def skip(path: str):
    return None


ACTIONS = {"load": load, "skip": skip}


def orders():
    return load("/orders")


def users(action: str):
    return ACTIONS[action]("/users")
