import os

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware

from backend.db import init_db

from backend.routers.router_children import router as router_children
from backend.routers.router_bf import router as router_bf
from backend.routers.router_sleep import router as router_sleep
from backend.routers.router_milestone import router as router_milestone
from backend.routers.router_wh import router as router_wh
from backend.routers.router_teeth import router as router_teeth
from backend.routers.router_speaking import router as router_speaking
from backend.routers.router_food import router as router_food
from backend.routers.router_diary import router as router_diary
from backend.routers.router_user import router as router_user

# Přehled API (/docs, /redoc, /openapi.json) je vypnutý, pokud není ENABLE_DOCS=1
# (lokálně si ho lze zapnout v backend/.env).
_docs_enabled = os.environ.get("ENABLE_DOCS") == "1"

app = FastAPI(
    title="MummyAS API",
    version="1.0.0",
    docs_url="/docs" if _docs_enabled else None,
    redoc_url="/redoc" if _docs_enabled else None,
    openapi_url="/openapi.json" if _docs_enabled else None,
)


def _client_ip(request: Request) -> str:
    """IP klienta; na Renderu je za proxy v hlavičce X-Forwarded-For."""
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


# Omezení počtu požadavků z jedné IP adresy (ochrana proti zahlcení / zkoušení).
limiter = Limiter(
    key_func=_client_ip,
    default_limits=[os.environ.get("RATE_LIMIT", "300/minute")],
)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
app.add_middleware(SlowAPIMiddleware)

# CORS: API přijímá požadavky jen z webové aplikace (a z lokálního vývoje).
# Další adresy lze přidat proměnnou CORS_ORIGINS (oddělené čárkou).
_default_origins = (
    "https://mummyas-web.onrender.com,"
    "http://localhost:8081,http://localhost:19006,http://127.0.0.1:8081"
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        o.strip()
        for o in os.environ.get("CORS_ORIGINS", _default_origins).split(",")
        if o.strip()
    ],
    allow_credentials=False,  # přihlášení jde přes hlavičku Authorization, ne cookies
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup():
    """Initialize database on app startup."""
    init_db()


@app.get("/health", include_in_schema=False)
@limiter.exempt
def health():
    """Kontrola, že API běží (používá Render)."""
    return {"status": "ok"}


# Include all routers
app.include_router(router_children)
app.include_router(router_bf)
app.include_router(router_sleep)
app.include_router(router_milestone)
app.include_router(router_wh)
app.include_router(router_teeth)
app.include_router(router_speaking)
app.include_router(router_food)
app.include_router(router_diary)
app.include_router(router_user, tags=["Users"])