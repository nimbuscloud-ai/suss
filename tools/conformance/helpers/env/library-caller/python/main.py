import os
from concurrent.futures import ThreadPoolExecutor

pool = ThreadPoolExecutor(max_workers=2)


def setting(name: str) -> str:
    return os.environ[name]


def region() -> str:
    return setting("REGION")


def bucket() -> str:
    return pool.submit(setting, "BUCKET").result()
