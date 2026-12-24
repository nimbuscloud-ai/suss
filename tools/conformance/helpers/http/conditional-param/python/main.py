import httpx

BASE = "http://127.0.0.1:18765"


def load(path: str):
    return httpx.get(f"{BASE}{path}")


def load_item(flag: bool):
    if flag:
        path = "/orders"
    else:
        path = "/invoices"
    return load(path)
