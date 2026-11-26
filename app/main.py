from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from app.core.config import BASE_DIR, settings
from app.core.database import Base, SessionLocal, engine
from app.routers import api, web
from app.services.seed import seed_initial_data


@asynccontextmanager
async def lifespan(_app: FastAPI):
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_initial_data(db)
    yield


app = FastAPI(
    title=settings.app_name,
    description="Safety-first Cisco Network Automation & Gemini AI Guardrail Web Application",
    version="1.0.0",
    lifespan=lifespan,
)

STATIC_DIR = BASE_DIR / "app" / "static"
STATIC_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

app.include_router(api.router)
app.include_router(web.router)
