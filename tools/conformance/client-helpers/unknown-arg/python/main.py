import httpx

BASE = "http://127.0.0.1:18765"


def load(path: str):
    return httpx.get(f"{BASE}{path}")


def orders():
    return load("/orders")


def dynamic_item(item_path: str):
    return load(item_path)
