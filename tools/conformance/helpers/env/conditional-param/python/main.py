import os


def setting(name: str) -> str:
    return os.environ[name]


def load_setting(is_primary: bool) -> str:
    name = "REPLICA_URL"
    if is_primary:
        name = "PRIMARY_URL"
    return setting(name)
