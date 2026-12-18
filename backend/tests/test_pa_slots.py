from datetime import UTC, datetime

from test_pa_support import MON, at

from app.modules.pa import slots
from app.modules.pa.types import Slot


def free(tz, busy=(), start="09:00", end="17:00", days=1, minutes=45):
    return slots.free_slots(list(busy), at(0), at(0, day=days), tz, start, end, minutes)


def test_intersection_across_time_zones():
    availability = {
        "vienna": free("Europe/Vienna"),  # 08:00-16:00 UTC
        "london": free("Europe/London"),  # 09:00-17:00 UTC
        "new_york": free("America/New_York"),  # 14:00-22:00 UTC
    }
    found = slots.candidates(availability, 45)
    inside = [c for c in found if not c.outside_hours_for]
    assert [c.start for c in inside] == [at(14), at(14, 30), at(15)]
    assert all(c.end <= at(16) for c in inside)
    assert found[0].start == at(14)  # best first: inside everyone's hours, earliest
    # Later options exist only by stretching someone's day, and say whose.
    assert found[len(inside)].outside_hours_for


def test_busy_time_is_removed_and_short_gaps_dropped():
    busy = [(at(14), at(14, 30)), (at(15), at(15, 50))]  # leaves 14:30-15:00 (too short) and 15:50-16:00
    availability = {"vienna": free("Europe/Vienna", busy), "new_york": free("America/New_York")}
    inside = [c for c in slots.candidates(availability, 45) if not c.outside_hours_for]
    assert inside == []
    availability = {"vienna": free("Europe/Vienna", busy[:1]), "new_york": free("America/New_York")}
    assert [c.start for c in slots.candidates(availability, 45) if not c.outside_hours_for] == [at(14, 30), at(15)]


def test_far_apart_zones_only_meet_outside_someones_hours():
    availability = {"vienna": free("Europe/Vienna"), "tokyo": free("Asia/Tokyo")}  # Tokyo 00:00-08:00 UTC
    found = slots.candidates(availability, 30)
    assert found and all(len(c.outside_hours_for) == 1 for c in found[:3])
    assert found[0].start == at(6)  # 07:00 in Vienna (early for Vienna), 15:00 in Tokyo


def test_no_overlap_and_weekends():
    assert slots.candidates({"a": free("Europe/Vienna"), "b": []}, 30) == []
    saturday = slots.free_slots([], at(0, day=5), at(0, day=7), "Europe/Vienna", "09:00", "17:00", 30)
    assert saturday == []


def test_working_hours_follow_daylight_saving():
    july = datetime(2027, 7, 12, tzinfo=UTC)  # Vienna is UTC+2 in summer
    summer = slots.free_slots([], july, july.replace(day=13), "Europe/Vienna", "09:00", "17:00", 30)
    preferred = [s for s in summer if s.preferred]
    assert (preferred[0].start.hour, preferred[0].end.hour) == (7, 15)
    assert slots.in_working_hours(at(8), at(9), "Europe/Vienna", "09:00", "17:00")
    assert not slots.in_working_hours(at(7, 30), at(8, 30), "Europe/Vienna", "09:00", "17:00")


def test_slot_type_rejects_extra_fields():
    import pytest
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        Slot(start=MON, end=at(1), title="Dentist")
