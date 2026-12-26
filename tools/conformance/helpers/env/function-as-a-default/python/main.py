import os


def plain(name: str) -> str:
    return os.environ[name]


def prefixed(name: str) -> str:
    return os.environ[f"APP_{name}"]


def with_default(name: str, fn=plain) -> str:
    return fn(name)


def region() -> str:
    return with_default("REGION")


def bucket() -> str:
    return with_default("BUCKET", prefixed)
