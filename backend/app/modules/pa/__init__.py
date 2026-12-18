"""Personal assistants and meeting scheduling.

Who may read a calendar:
    calendar.py   the only code that touches the calendar table (behind `CalendarProvider`)
    adapters.py   a PA, speaking for one user; answers with free slots and yes/no only (types.py)
    chat.py       the owner's own PA
    router.py     the owner-only HTTP routes
Who may not: manager.py (the temporary manager), which only sends the four PA messages.
"""

from . import models as _models  # noqa: F401  (registers the module's tables)
from .router import router
from .seed import seed_calendars

__all__ = ["router", "startup"]


async def startup() -> None:
    """Demo data: users that exist but have an empty calendar get a seeded one."""
    await seed_calendars()
