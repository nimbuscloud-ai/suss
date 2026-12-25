import requests


def get_bound_secret():
    response = requests.get("/bound/secret")
    if response.status_code == 403:
        return None
    return response.json()


def get_table_guard_data():
    response = requests.get("/table-guard/data")
    if response.status_code == 401:
        return None
    return response.json()


def get_pkg_protected():
    response = requests.get("/pkg-guard/protected")
    if response.status_code == 401:
        return None
    return response.json()
