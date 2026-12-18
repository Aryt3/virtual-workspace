import importlib
import pkgutil
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import modules
from app.core import auth, decisions, events, users
from app.core import models as _core_models  # noqa: F401  (registers shared tables)
from app.core.config import settings
from app.core.db import init_db

# Every package under app/modules is loaded automatically. A module may expose:
#   router    - a FastAPI APIRouter, mounted as-is
#   startup() - an async function run once after the tables exist
_loaded = [importlib.import_module(f"app.modules.{m.name}") for m in pkgutil.iter_modules(modules.__path__)]


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    for module in _loaded:
        if hasattr(module, "startup"):
            await module.startup()
    yield


app = FastAPI(title="Virtual Workspace", lifespan=lifespan)
app.add_middleware(auth.AuthMiddleware)  # added before CORS so CORS wraps it and 401s still carry CORS headers
app.add_middleware(
    CORSMiddleware, allow_origins=settings.cors_origins, allow_methods=["*"], allow_headers=["*"]
)
for core_router in (auth.router, events.router, users.router, decisions.router):
    app.include_router(core_router)
for module in _loaded:
    if hasattr(module, "router"):
        app.include_router(module.router)


@app.get("/api/health")
async def health() -> dict:
    return {"ok": True, "modules": [m.__name__.rsplit(".", 1)[-1] for m in _loaded]}
