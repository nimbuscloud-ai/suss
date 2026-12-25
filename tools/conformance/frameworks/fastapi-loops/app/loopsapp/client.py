import requests


def get_loop_items():
    response = requests.get("/loop/items")
    if response.status_code == 401:
        return None
    return response.json()


def post_loop_item():
    response = requests.post("/loop/items")
    if response.status_code == 401:
        return None
    return response.json()


def get_changed_first():
    return requests.get("/changed/first").json()


def get_changed_extra():
    return requests.get("/changed/extra").json()


def get_wrapped_item(item_id: str):
    response = requests.get(f"/wrapped/item?id={item_id}")
    if response.status_code == 404:
        return None
    if response.status_code == 503:
        return None
    return response.json()


def get_by_name_ping():
    return requests.get("/by-name/ping").json()


def post_by_name_ping():
    return requests.post("/by-name/ping").json()


def get_rest_info():
    return requests.get("/rest/info").json()
