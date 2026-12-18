# /// script
# dependencies = ["playwright"]
# ///
"""Calendar and booking regressions. Run with a local Vite dev server; see README.md."""

import os
from datetime import datetime
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def point(column, minute):
    box = column.bounding_box()
    return box["x"] + box["width"] / 2, box["y"] + box["height"] * minute / 1440


def swipe(page, column):
    grid = page.locator("[data-slot=time-grid]")
    before = grid.evaluate("el => el.scrollTop")
    x, y = point(column, 720)
    touch = page.context.new_cdp_session(page)
    for i in range(10):
        touch.send("Input.dispatchTouchEvent", {
            "type": "touchStart" if not i else "touchMove",
            "touchPoints": [{"x": x, "y": y - 15 * i}],
        })
    touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    touch.detach()
    page.wait_for_function("old => document.querySelector('[data-slot=time-grid]').scrollTop > old", arg=before)
    expect(page.locator('[data-block="draft"], [role="dialog"]')).to_have_count(0)


def check(browser, origin, width):
    context = browser.new_context(viewport={"width": width, "height": 844}, has_touch=True,
                                  timezone_id="America/Los_Angeles", reduced_motion="reduce")
    context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(origin + "/") else route.abort())
    page = context.new_page()
    # Vite can append a version to the module URL during hot reload.
    clients = []
    page.on("request", lambda req: clients.append(req.url) if "/src/api/client.ts" in req.url else None)
    page.clock.set_fixed_time(datetime.fromisoformat("2026-12-16T10:15:00+01:00"))
    page.goto(origin + "/calendar?mock=1")
    today = page.locator('[data-column="2026-12-16"]')
    review = today.locator('[data-block="event"]').filter(has_text="Design review")
    expect(review).to_be_in_viewport(ratio=0.95)
    expect(page.locator("[data-now-label]")).to_have_text("10:15")  # Mara's zone, not the browser's.
    swipe(page, today)
    page.locator('[aria-label="Calendar view"]').get_by_text("Team", exact=True).click()
    free = page.locator("[data-free-band]")
    expect(free).to_have_count(3)
    me = page.locator('[data-column="u-mara"]')
    swipe(page, me)
    if width != 390:
        context.close()
        return

    # Hold back both kinds of day-specific data. Neither may be treated as an empty calendar.
    page.evaluate("""async url => {
        const {api} = await import(url);
        window.delayed = {};
        for (const name of ['availability', 'calendar']) {
            const read = api[name];
            api[name] = (...args) => new Promise(resolve => {
                delayed[name] = () => resolve(read(...args));
            });
        }
        api.requestMeeting = async data => { window.submitted = data; throw Error('Mock intercepted'); };
    }""", clients[0])
    page.get_by_role("button", name="Next day", exact=True).click()
    expect(page.locator("h1")).to_contain_text("Thu 17")
    page.wait_for_function("Boolean(delayed.availability && delayed.calendar)")
    expect(free).to_have_count(0)
    page.mouse.click(*point(me, 802))
    expect(page.get_by_role("dialog")).to_have_count(0)
    page.evaluate("delayed.availability()")
    expect(page.locator('[data-block="busy"]').first).to_be_visible()
    expect(free).to_have_count(0)
    page.evaluate("delayed.calendar()")
    expect(free).to_have_count(3)

    # The 13:15–13:45 drag fits just 15 minutes after the scheduler rounds up to 13:30.
    page.mouse.move(*point(me, 797))
    page.mouse.down()
    page.mouse.move(*point(me, 823), steps=5)
    page.mouse.up()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_contain_text("Workspace members")
    expect(dialog).to_contain_text("13:15–13:45")
    expect(dialog).to_contain_text("13:30")
    expect(dialog.locator('[role="checkbox"][aria-checked="true"]')).to_have_count(4)
    durations = dialog.get_by_role("radiogroup", name="Duration in minutes")
    expect(durations.get_by_role("radio")).to_have_count(1)
    expect(durations.get_by_role("radio", name="15 minutes")).to_be_checked()
    dialog.get_by_label("Title").fill("Planning")
    dialog.get_by_role("button", name="Find a time").click()
    page.wait_for_function("window.submitted")
    assert page.evaluate("submitted.duration_minutes") == 15
    assert page.evaluate("submitted.window_start") == "2026-12-17T12:15:00.000Z"
    assert page.evaluate("submitted.window_end") == "2026-12-17T12:45:00.000Z"
    context.close()


if __name__ == "__main__":
    origin = os.getenv("VW_URL", "http://localhost:5173").rstrip("/")
    if urlsplit(origin).hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("Use a local Vite server")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=os.getenv("PW_CHANNEL") or None)
        for width in (390, 820):
            check(browser, origin, width)
        browser.close()
