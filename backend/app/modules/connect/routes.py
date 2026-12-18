from typing import Annotated

from fastapi import APIRouter, Depends

from app.core.models import User
from app.core.users import current_user

from . import auth

router = APIRouter(tags=["connect"])

Owner = Annotated[User, Depends(current_user)]  # the human, in the workspace UI (X-User-Id)
PA = Annotated[User, Depends(auth.pa_user)]  # the outside assistant, acting for the token's owner


# ---- for the owner: the connection token -------------------------------------------------------------


@router.post("/api/connect/token")
async def create_token(user: Owner) -> dict:
    """Create the caller's connection token, or rotate it. The token is in this response and nowhere else."""
    token = await auth.issue(user.id)
    return {"token": token, **await auth.status(user.id)}


@router.get("/api/connect/token")
async def token_status(user: Owner) -> dict:
    return await auth.status(user.id)


@router.delete("/api/connect/token")
async def revoke_token(user: Owner) -> dict:
    await auth.revoke(user.id)
    return await auth.status(user.id)
