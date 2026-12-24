import os


def setting(name: str) -> str | None:
    return os.environ[name]


def nothing(name: str) -> str | None:
    return None


SOURCES = {"setting": setting, "nothing": nothing}


def region() -> str | None:
    return setting("REGION")


def bucket(source: str) -> str | None:
    return SOURCES[source]("BUCKET")
