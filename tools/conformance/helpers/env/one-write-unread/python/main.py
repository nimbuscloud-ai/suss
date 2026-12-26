import os


def region(given: str | None = None) -> str:
    name = "REGION"
    if given:
        name = given
    return os.environ[name]
