from .cross_router import cross_router


@cross_router.get("/late")
async def cross_late():
    return {"cross": "late"}
