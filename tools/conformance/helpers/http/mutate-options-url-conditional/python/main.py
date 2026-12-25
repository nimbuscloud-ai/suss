import httpx

BASE = "http://127.0.0.1:18765"


def request(options: dict[str, str]):
    options["url"] = "/api/v3" + options["url"]
    return httpx.request(options["method"], f'{BASE}{options["url"]}')


def load_item(flag: bool):
    if flag:
        method = "POST"
        url = "/admin/orders"
    else:
        method = "GET"
        url = "/orders"
    return request({"method": method, "url": url})
