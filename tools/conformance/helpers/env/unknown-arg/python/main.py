import os


def setting(name: str) -> str:
    return os.environ[name]


def region() -> str:
    return setting("REGION")


def dynamic_setting(name: str) -> str:
    return setting(name)
