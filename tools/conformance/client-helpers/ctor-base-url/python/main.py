import httpx


class ApiClient:
    def __init__(self, base_url: str):
        self.base_url = base_url

    def load(self, path: str):
        return httpx.get(f"{self.base_url}{path}")


client = ApiClient("http://127.0.0.1:18765/v1")


def orders():
    return client.load("/orders")


def users():
    return client.load("/users")
