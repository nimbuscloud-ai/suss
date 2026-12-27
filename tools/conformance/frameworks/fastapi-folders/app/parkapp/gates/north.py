from fastapi import APIRouter

router = APIRouter()


@router.get("/{gate_id}")
def show_gate(gate_id: int):
    return {"id": gate_id}
