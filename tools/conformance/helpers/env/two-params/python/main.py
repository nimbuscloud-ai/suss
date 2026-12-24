import os


def setting(service: str, key: str) -> str:
    return os.environ[f"{service}_{key}"]


def orders_host() -> str:
    return setting("ORDERS", "HOST")


def users_port() -> str:
    return setting("USERS", "PORT")
