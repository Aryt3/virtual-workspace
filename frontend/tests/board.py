# /// script
# dependencies = ["playwright"]
# ///
"""Mock-only Chromium checks. Run `uv run --script tests/board.py` with Vite running."""
import os
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

BASE = os.getenv("VW_URL", "http://localhost:5173").rstrip("/")
if urlsplit(BASE).hostname not in {"localhost", "127.0.0.1", "::1"}:
    raise ValueError("Run Board checks only against a local frontend")


def board(browser, width):
    page = browser.new_page(
        viewport={"width": width, "height": 844},
        has_touch=width < 900, is_mobile=width < 900, reduced_motion="reduce",
    )
    page.goto(f"{BASE}/board?mock=1")
    assert page.evaluate("sessionStorage.getItem('workbench.mock')") == "1"
    expect(page.get_by_role("region", name="Backlog")).to_be_visible()
    return page


def touch(page, width):
    session = page.context.new_cdp_session(page)
    todo = page.get_by_role("region", name="To do")
    audit = todo.get_by_role("link", name="Seat map accessibility audit")
    box = audit.bounding_box()
    y = box["y"] + box["height"] / 2

    def swipe(start, end, hold=False):
        def dispatch(kind, points):
            session.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})

        dispatch("touchStart", [{"x": start, "y": y}])
        if hold:
            expect(page.locator("[data-slot=page-header]")).to_contain_text("Position")
        for step in range(1, 13):
            dispatch("touchMove", [{"x": start + (end - start) * step / 12, "y": y}])
        dispatch("touchEnd", [])

    # A swipe on this card used to save a move to Backlog instead of scrolling.
    x = min(width - 30, box["x"] + box["width"] / 2)
    swipe(x, x - 205)
    page.wait_for_function("document.querySelector('section[aria-label=\"To do\"]').parentElement.scrollLeft > 10")
    expect(audit).to_be_visible()
    if width == 820:
        todo.evaluate("el => el.parentElement.scrollLeft = 0")
        title = "Partial refunds for cancelled sailings"
        source = page.get_by_role("link", name=title).bounding_box()
        swipe(source["x"] + 80, box["x"] + 75, hold=True)
        expect(todo.get_by_role("link", name=title)).to_be_visible()
    if width == 390:
        # Save the finite glow for when the off-screen lane is first revealed.
        page.emulate_media(reduced_motion="no-preference")
        marker = page.locator(".question-indicator")
        expect(marker).to_have_css("animation-play-state", "paused")
        marker.scroll_into_view_if_needed()
        expect(marker).to_have_css("animation-play-state", "running")
        expect(marker).to_have_css("animation-iteration-count", "3")
        marker.evaluate("el => el.getAnimations().forEach(a => a.finish())")
        expect(marker).to_have_css("box-shadow", "none")
        expect(marker).to_have_text("Needs you")
    page.close()


def desktop(page):
    backlog = page.get_by_role("region", name="Backlog")
    todo = page.get_by_role("region", name="To do")
    progress = page.get_by_role("region", name="In progress")
    # All five lanes must fit with the expanded 240px sidebar.
    expect(page.get_by_role("region", name="Done")).to_be_in_viewport(ratio=0.99)
    expect(progress.get_by_role("link", name="Mobile checkout")).to_contain_text("Needs you")
    header = page.locator("[data-slot=page-header]")
    first = backlog.get_by_role("link").first
    title = first.get_attribute("aria-label")
    first.press("Space")
    expect(header).to_contain_text("Backlog")
    page.keyboard.press("ArrowRight")
    expect(header).to_contain_text("To do")
    page.keyboard.press("ArrowDown")
    expect(header).to_contain_text("Position 2")
    page.keyboard.press("Enter")
    expect(todo.get_by_role("link").nth(1)).to_have_accessible_name(title)
    expect(todo.get_by_role("button", name=f"Actions for {title}")).to_be_attached()
    todo.get_by_role("link", name=title).hover()
    heading = progress.get_by_role("heading").bounding_box()
    page.mouse.down()
    page.mouse.move(heading["x"] + 10, heading["y"] + 10, steps=12)
    expect(header).to_contain_text("In progress")
    page.mouse.up()
    expect(progress.get_by_role("link").first).to_have_accessible_name(title)

    backlog.get_by_role("button", name="Add a task to Backlog").click()
    field = backlog.get_by_role("textbox", name="New task title")
    field.fill("Review fares")
    field.press("Enter")
    field.fill("Next draft")
    actions = backlog.get_by_role("button", name="Actions for Review fares")
    expect(actions).to_be_attached()
    expect(field).to_have_value("Next draft")
    field.press("Escape")
    actions.click()
    page.get_by_role("menuitem", name="Offer to").click()
    expect(page.get_by_text("Fewest open tasks")).to_be_visible()
    page.keyboard.press("Escape")
    backlog.get_by_role("button", name="Add details to Review fares").click()
    dialog = page.get_by_role("dialog")
    dialog.get_by_label("Description").fill("Check the fare difference before confirmation.")
    skill = dialog.get_by_label("Required expertise")
    skill.fill("Python")
    skill.press("Enter")
    dialog.get_by_role("combobox").click()
    page.get_by_role("option", name="Mara").click()
    dialog.get_by_role("button", name="Save changes").click()
    edited = backlog.get_by_role("link", name="Review fares")
    expect(edited).to_contain_text("python")
    expect(edited.get_by_role("img", name="Mara")).to_be_visible()
    actions.click()
    page.get_by_role("menuitem", name="Edit details").click()
    expect(dialog.get_by_label("Description")).to_have_value("Check the fare difference before confirmation.")
    page.close()


def concurrent_edit(browser):
    # Intercept Vite's API module to settle a move *after* a newer task event.
    page = browser.new_page(viewport={"width": 1280, "height": 844}, reduced_motion="reduce")
    clients = []
    page.on("request", lambda r: clients.append(r.url) if urlsplit(r.url).path == "/src/api/client.ts" else None)
    page.goto(f"{BASE}/board?mock=1")
    backlog = page.get_by_role("region", name="Backlog")
    todo = page.get_by_role("region", name="To do")
    card = backlog.locator('a[href="/tasks/t-refunds"]')
    expect(card).to_be_visible()
    page.evaluate("""async url => {
        const {api} = await import(url);
        const task = await api.task('t-refunds');
        const events = new BroadcastChannel('workbench-mock');
        api.patchTask = (_, move) => new Promise((resolve, reject) => {
            window.edit = (title, offset) => events.postMessage({
                type: 'task.updated', topic: 'mock',
                data: {...task, title, updated_at: new Date(Date.parse(task.updated_at) + offset).toISOString()}
            });
            window.finish = ok => ok ? resolve({...task, ...move}) : reject(Error('Rejected'));
        });
    }""", clients[0])
    for success in (True, False):
        title = "Updated by teammate" if success else "Edited during failed move"
        card.press("Space")
        page.keyboard.press("ArrowRight")
        expect(page.locator("[data-slot=page-header]")).to_contain_text("To do")
        page.keyboard.press("Enter")
        expect(todo.locator('a[href="/tasks/t-refunds"]')).to_be_visible()
        page.evaluate("args => window.edit(...args)", [title, 1000 if success else 2000])
        expect(todo.get_by_role("link", name=title)).to_be_visible()
        page.evaluate("ok => window.finish(ok)", success)
        expect(backlog.get_by_role("link", name=title)).to_be_visible()
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=os.getenv("PW_CHANNEL") or None)
        concurrent_edit(browser)
        for width in (390, 820):
            touch(board(browser, width), width)
        desktop(board(browser, 1280))
        browser.close()
        print("Board: touch, keyboard, mouse and task details passed.")
