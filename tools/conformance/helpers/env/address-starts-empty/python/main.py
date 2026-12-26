import os


def region(ready: bool) -> str | None:
    name = None
    if ready:
        name = "REGION"
    if name:
        return os.environ[name]
    return None
