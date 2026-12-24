import os


def setting(name: str) -> str:
    return os.environ[name]


def region() -> str:
    return setting("REGION")


def bucket() -> str:
    args = ["BUCKET"]
    return setting(*args)
