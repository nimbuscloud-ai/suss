from fastapi import APIRouter, Depends, Header, HTTPException


def current_user(authorization: str = Header(default="")):
    if authorization == "":
        raise HTTPException(status_code=401)
    return authorization


# Every route on this router needs a user.
class UserAPIRouter(APIRouter):
    def __init__(self, prefix: str = "", **kwargs):
        super().__init__(prefix=prefix, dependencies=[Depends(current_user)], **kwargs)
