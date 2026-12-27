import os


class Settings:
    def __getitem__(self, name: str) -> str:
        return os.environ[name]


class AppSettings:
    def __getitem__(self, name: str) -> str:
        return os.environ[f"APP_{name}"]


settings = Settings()


def region() -> str:
    return settings["REGION"]


def bucket() -> str:
    app_settings = AppSettings()
    return app_settings["BUCKET"]
