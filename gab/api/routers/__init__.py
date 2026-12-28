# -*- coding: utf-8 -*-
"""
FastAPI 业务路由包 (GAB API Routers)
按业务域拆分：system, games, tools, queues_schedules, adapters, remote
"""

from gab.api.routers.adapters import router as adapters_router
from gab.api.routers.games import router as games_router
from gab.api.routers.processes import router as processes_router
from gab.api.routers.queues_schedules import router as queues_schedules_router
from gab.api.routers.remote import router as remote_router
from gab.api.routers.system import router as system_router
from gab.api.routers.system_diagnostics import router as system_diagnostics_router
from gab.api.routers.tools import router as tools_router

ALL_ROUTERS = (
    system_router,
    system_diagnostics_router,
    games_router,
    tools_router,
    processes_router,
    queues_schedules_router,
    adapters_router,
    remote_router,
)
