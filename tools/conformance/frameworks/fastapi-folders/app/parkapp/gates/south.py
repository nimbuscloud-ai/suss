from fastapi import APIRouter

router = APIRouter()


@router.delete("/{gate_id}")
def close_gate(gate_id: int):
    return {"closed": gate_id}
