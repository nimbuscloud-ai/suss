from fastapi import APIRouter

router = APIRouter()


@router.post("/", status_code=201)
async def book_visit(people: int):
    return {"people": people}
