from fastapi import HTTPException, Request


def require_token(request: Request) -> None:
    if request.headers.get("x-token") != "ok":
        raise HTTPException(status_code=401, detail="unauthorized")


def require_role(request: Request) -> None:
    if request.headers.get("x-role") != "admin":
        raise HTTPException(status_code=403, detail="admin role required")


def attach_member_dep(request: Request) -> None:
    if request.headers.get("x-member") == "ada":
        request.state.member = "ada"


def check_member_dep(request: Request) -> None:
    if getattr(request.state, "member", None) is None:
        raise HTTPException(status_code=401, detail="unauthorized")
