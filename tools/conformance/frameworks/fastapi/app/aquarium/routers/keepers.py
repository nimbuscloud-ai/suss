from typing import Annotated

from fastapi import APIRouter, Depends

from ..dependencies import current_keeper, read_token

router = APIRouter()


@router.get("/keepers/me")
async def read_me(keeper: Annotated[dict, Depends(current_keeper)]):
    return keeper


@router.get("/keepers/badge")
async def read_badge(token: Annotated[str, Depends(read_token)]):
    return {"token": token}


@router.get("/keepers/{keeper_id}")
async def read_keeper(keeper_id: int):
    return {"id": keeper_id}
