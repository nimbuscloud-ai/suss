from .cross_router import cross_router


@cross_router.get("/early")
async def cross_early():
    return {"cross": "early"}
