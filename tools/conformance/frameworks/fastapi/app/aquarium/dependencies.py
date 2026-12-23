from typing import Annotated

from fastapi import Depends, Header, HTTPException, status
from fastapi.security import OAuth2PasswordBearer

read_token = OAuth2PasswordBearer(tokenUrl="token")


async def check_station(x_station: Annotated[str, Header()]):
    if x_station != "reef-desk":
        raise HTTPException(status_code=400, detail="Unknown station")


async def current_keeper(token: Annotated[str, Depends(read_token)]):
    if token != "ada":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not one of the keepers",
        )

    return {"name": token}
