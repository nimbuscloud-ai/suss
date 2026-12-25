import httpx

BASE = "http://127.0.0.1:18765"


class Requests:
    def __init__(self, api):
        self.api = api

    def load(self, path: str):
        return self.api.get(f"{BASE}{path}")


requests = Requests(httpx.Client())


def orders():
    return requests.load("/orders")


def users():
    return requests.load("/users")
