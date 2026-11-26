import inspect
from typing import Any
from fastapi import Depends, HTTPException, Request, status
from fastapi.templating import Jinja2Templates
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import BASE_DIR, settings
from app.core.database import get_db
from app.core.security import has_minimum_role, session_manager
from app.models.entities import User
from app.services.ai_assistant import ai_assistant

SESSION_COOKIE_NAME = "netauto_session"

templates = Jinja2Templates(directory=str(BASE_DIR / "app" / "templates"))
_TR_PARAMS = list(inspect.signature(templates.TemplateResponse).parameters.keys())
_NEW_STARLETTE_SIGNATURE = len(_TR_PARAMS) >= 2 and _TR_PARAMS[0] == "request"


def render_page(
    request: Request,
    template_name: str,
    context: dict[str, Any] | None = None,
    *,
    status_code: int = 200,
):
    gemini_ok, gemini_status = ai_assistant.is_gemini_configured()
    merged: dict[str, Any] = {
        "request": request,
        "app_name": settings.app_name,
        "gemini_ready": gemini_ok,
        "gemini_status_text": gemini_status,
        "gemini_model": settings.gemini_model,
    }
    if context:
        merged.update(context)

    if _NEW_STARLETTE_SIGNATURE:
        return templates.TemplateResponse(request=request, name=template_name, context=merged, status_code=status_code)
    return templates.TemplateResponse(template_name, merged, status_code=status_code)


def get_client_ip(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return "127.0.0.1"


def get_current_user_optional(
    request: Request,
    db: Session = Depends(get_db),
) -> User | None:
    token = request.cookies.get(SESSION_COOKIE_NAME)
    payload = session_manager.verify_token(token)
    if not payload:
        return None
    uid = payload.get("uid")
    if not uid:
        return None
    user = db.execute(select(User).where(User.id == int(uid), User.is_active.is_(True))).scalar_one_or_none()
    return user


def require_user(user: User | None = Depends(get_current_user_optional)) -> User:
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")
    return user


def require_operator(user: User = Depends(require_user)) -> User:
    if not has_minimum_role(user.role, "operator"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Operator or Admin privileges are required for this action.",
        )
    return user


def require_admin(user: User = Depends(require_user)) -> User:
    if not has_minimum_role(user.role, "admin"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator privileges are required for this action.",
        )
    return user
