from fastapi import APIRouter

router = APIRouter()


@router.get("/{bench_id}")
def show_bench(bench_id: int):
    return {"id": bench_id}
