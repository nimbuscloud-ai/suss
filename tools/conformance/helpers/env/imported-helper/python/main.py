from helper import setting


def region() -> str:
    return setting("REGION")


def bucket() -> str:
    return setting("BUCKET")
