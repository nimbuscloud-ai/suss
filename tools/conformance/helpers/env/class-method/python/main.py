import os


class EnvConfig:
    def setting(self, name: str) -> str:
        return os.environ[name]


config = EnvConfig()


def region() -> str:
    return config.setting("REGION")


def bucket() -> str:
    return config.setting("BUCKET")
