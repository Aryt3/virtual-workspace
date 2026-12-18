"""Outside personal assistants (ChatGPT dots, Grok Bot) as first-class PAs.

Such a product cannot be pushed to, so it always initiates: every PA has an inbox here that the outside
assistant watches with its owner's connection token, over plain HTTPS or MCP.

    auth.py          per-user token (hash only); every external call acts strictly as that user's PA
    inbox.py         the PA inbox: enqueue / long-poll fetch / typed reply
    schemas.py       what may cross the boundary (availability replies: free intervals and nothing else)
    service.py       manager chat, rooms, board watcher, decisions, agent tree
    mcp_server.py    the same operations as MCP tools at /mcp
    instructions.py  the setup text the owner pastes into their assistant

This module is the transport behind the pa module's `dots` and `grok` adapters, so it imports from pa
(and reuses the execution module's ingest logic); see docs/CONTRACT.md.
"""

from app.modules.pa import adapters as _pa_adapters

from . import auth, inbox, mcp_server
from . import models as _models  # noqa: F401  (registers the module's tables)
from .routes import router

__all__ = ["router", "startup"]

_pa_adapters.set_external_inbox(inbox)


async def startup() -> None:
    await auth.load()
    await mcp_server.start()
