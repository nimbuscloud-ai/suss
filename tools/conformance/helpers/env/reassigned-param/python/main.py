import os


def setting(name: str) -> str:
    name = f"APP_{name}"
    return os.environ[name]


def region() -> str:
    return setting("REGION")


def bucket() -> str:
    return setting("BUCKET")
