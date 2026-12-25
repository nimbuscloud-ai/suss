import requests


def get_cast_getattr():
    response = requests.get("/cast/getattr")
    if response.status_code == 401:
        return None
    return response.json()


def get_helper_attr():
    return requests.get("/helper/attr").json()


def get_helper_imported():
    return requests.get("/helper/imported").json()


def get_class_member_item():
    return requests.get("/class-member/item").json()


def get_table_orders():
    return requests.get("/table/orders").json()


def get_table_users():
    return requests.get("/table/users").json()


def get_choice_item():
    response = requests.get("/choice/item")
    if response.status_code == 201:
        return response.json()
    return response.json()
