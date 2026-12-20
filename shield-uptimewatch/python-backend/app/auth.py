from typing import Annotated, Any

import jwt
from fastapi import Header, HTTPException

from app.settings import settings


async def require_user(
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Authentication required.")

    token = authorization.removeprefix("Bearer ")
    try:
        claims = jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=["HS256"],
            issuer="shield-uptimewatch",
        )
    except jwt.InvalidTokenError as exc:
        raise HTTPException(status_code=401, detail="Invalid or expired session.") from exc

    try:
        claims["sub"] = int(claims["sub"])
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=401, detail="Invalid session claims.") from exc
    if claims.get("role") not in {"admin", "agency_user", "client"}:
        raise HTTPException(status_code=403, detail="Unsupported account role.")
    return claims


async def require_admin(
    authorization: Annotated[str | None, Header()] = None,
) -> dict[str, Any]:
    claims = await require_user(authorization)
    if claims["role"] not in {"admin", "agency_user"}:
        raise HTTPException(status_code=403, detail="Agency administrator access required.")
    return claims
