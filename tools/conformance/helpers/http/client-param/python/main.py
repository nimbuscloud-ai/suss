import httpx

BASE = "http://127.0.0.1:18765"

client = httpx.Client()


def load(api, path: str):
    return api.get(f"{BASE}{path}")


def orders():
    return load(client, "/orders")


def users():
    return load(client, "/users")
