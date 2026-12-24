import os


def setting(options: dict[str, str]) -> str:
    return os.environ[options["name"]]


def region() -> str:
    return setting({"name": "REGION"})


def bucket() -> str:
    return setting({"name": "BUCKET"})
