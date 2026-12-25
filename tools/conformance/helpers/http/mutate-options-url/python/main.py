import httpx

BASE = "http://127.0.0.1:18765"


def request(options: dict[str, str]):
    options["url"] = "/api/v3" + options["url"]
    return httpx.request(options.get("method", "GET"), f'{BASE}{options["url"]}')


def orders():
    return request({"url": "/orders"})


def users():
    return request({"url": "/users"})
