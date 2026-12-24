import os


def raw_setting(name: str) -> str:
    return os.environ[name]


def app_setting(key: str) -> str:
    return raw_setting(f"APP_{key}")


def region() -> str:
    return app_setting("REGION")


def bucket() -> str:
    return app_setting("BUCKET")
