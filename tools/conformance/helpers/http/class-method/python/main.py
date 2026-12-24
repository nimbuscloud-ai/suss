import httpx

BASE = "http://127.0.0.1:18765"


class ApiClient:
    def load(self, path: str):
        return httpx.get(f"{BASE}{path}")


client = ApiClient()


def orders():
    return client.load("/orders")


def users():
    return client.load("/users")
