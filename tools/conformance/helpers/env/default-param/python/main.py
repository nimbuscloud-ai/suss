import os


def setting(name: str = "REGION") -> str:
    return os.environ[name]


def default_region() -> str:
    return setting()


def bucket() -> str:
    return setting("BUCKET")
