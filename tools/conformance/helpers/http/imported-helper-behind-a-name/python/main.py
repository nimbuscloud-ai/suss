from request import request

api = {"get": request}


def orders():
    return api["get"]("/orders")


def users():
    return api["get"]("/users")
