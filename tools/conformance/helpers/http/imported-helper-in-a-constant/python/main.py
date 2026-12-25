from request import request

load = request


def orders():
    return load("/orders")


def users():
    return load("/users")
