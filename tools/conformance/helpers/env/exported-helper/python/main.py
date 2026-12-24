import os

__all__ = ["region", "setting"]


def setting(name: str) -> str:
    return os.environ[name]


def region() -> str:
    return setting("REGION")
