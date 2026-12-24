from helper import load


def orders():
    return load("/orders")


def users():
    return load("/users")
