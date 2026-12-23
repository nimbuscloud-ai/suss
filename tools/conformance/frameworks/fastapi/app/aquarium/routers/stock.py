from fastapi import APIRouter

router = APIRouter()

STOCK = [{"name": "Krill"}, {"name": "Kelp"}, {"name": "Salt"}]


@router.get("/stock/")
async def list_stock(skip: int = 0, limit: int = 10):
    return STOCK[skip : skip + limit]
