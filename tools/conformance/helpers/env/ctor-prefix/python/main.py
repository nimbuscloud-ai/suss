import os


class EnvConfig:
    def __init__(self, prefix: str) -> None:
        self.prefix = prefix

    def setting(self, key: str) -> str:
        return os.environ[f"{self.prefix}{key}"]


config = EnvConfig("APP_")


def region() -> str:
    return config.setting("REGION")


def bucket() -> str:
    return config.setting("BUCKET")
