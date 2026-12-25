from fastapi import APIRouter


class RouteLoader:
    pass


def _load(router: APIRouter) -> None:
    @router.get("/item")
    async def class_member_item():
        return {"from": "class-member"}


RouteLoader.load = staticmethod(_load)
