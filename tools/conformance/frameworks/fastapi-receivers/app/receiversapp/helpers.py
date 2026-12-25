from fastapi import APIRouter


def setup_attr(router: APIRouter) -> None:
    @router.get("/attr")
    async def helper_attr():
        return {"via": "attr"}


def setup_imported(router: APIRouter) -> None:
    @router.get("/imported")
    async def helper_imported():
        return {"via": "imported"}
