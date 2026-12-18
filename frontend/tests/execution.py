# /// script
# dependencies = ["playwright"]
# ///
"""Run against a local Vite server: uv run tests/execution.py. Only the mock project is touched."""

import os
import re
from urllib.parse import urlsplit

from playwright.sync_api import Page, expect, sync_playwright

BASE = os.getenv("VW_URL", "http://localhost:5173").rstrip("/")


def check_execution(page: Page):
    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    page.goto(f"{BASE}/tasks/t-checkout?mock=1")
    canvas = page.get_by_label("Agent tree", exact=True).locator(".react-flow")
    nodes = canvas.locator(".react-flow__node")
    expect(nodes).to_have_count(12)
    expect(canvas.locator(".question-indicator")).to_have_text("Needs you")
    expect(canvas.locator(".question-indicator")).to_have_css("animation-name", "none")
    page.get_by_role("radio", name="1 level", exact=True).click()
    expect(nodes).to_have_count(1)
    button("1 Needs you").click()
    answer = page.get_by_placeholder("Type your answer")
    answer.fill("Use navy.")
    button("1 Failed").click()
    expect(page.get_by_role("log")).to_contain_text("expected integer")
    button("1 Needs you").click()
    expect(answer).to_have_value("Use navy.")
    page.get_by_role("radio", name="All", exact=True).click()
    button("Pause").click()
    expect(page.get_by_text("Pausing · finishing current step")).to_be_visible()
    expect(button("4 Paused")).to_be_visible()
    expect(button("1 Needs you")).to_be_visible()
    button("Resume").click()
    expect(button("4 Running")).to_be_visible()
    expect(button("1 Pending")).to_be_visible()

    # Exercise an asymmetric fork without changing the default sample project.
    page.evaluate("""() => {
      const events = new BroadcastChannel('workbench-mock');
      for (let i = 0; i < 23; i++) {
        const created_at = new Date(Date.now() + i).toISOString();
        events.postMessage({type:'agent_node.upserted', topic:'mock', data:{
          id:'test-' + i, parent_id:'n-api', task_id:'t-checkout', name:'Worker ' + i,
          meta:{run_id:'r-checkout'}, status:'running', source:'docker', created_at, updated_at:created_at
        }});
      }
      events.close();
    }""")
    expect(nodes).to_have_count(35)
    button("Fit the tree").click()
    paths = canvas.locator("[data-branch]")
    expect(paths).to_have_count(34)
    assert paths.evaluate_all("paths => paths.every(p => getComputedStyle(p).fill === 'none')")
    expect(canvas.locator('[data-id="test-22"]')).to_be_in_viewport()

    page.set_viewport_size({"width": 768, "height": 1024})
    page.locator('[data-slot="sidebar-trigger"]').click()
    page.get_by_role("radio", name="Agent tree", exact=True).click()
    page.get_by_role("radio", name="1 level", exact=True).click()
    expect(nodes).to_have_count(1)
    button("1 Needs you").click()
    expect(answer).to_be_visible()
    expect(nodes.first).to_be_hidden()
    page.set_viewport_size({"width": 390, "height": 844})
    expect(answer).to_have_value("Use navy.")
    expect(answer).to_be_in_viewport()

    page.set_viewport_size({"width": 1440, "height": 900})
    page.goto(f"{BASE}/shared/mock-t-checkout?mock=1")
    button("1 Needs input").click()
    expect(page.locator(".needs-you-marker")).to_have_count(0)
    expect(answer).to_have_count(0)
    expect(page.get_by_label("Message the lead agent")).to_have_count(0)
    expect(button("Pause")).to_have_count(0)


def check_history_and_inactive_caches(page: Page):
    def visit(path):
        page.locator(f'a[href="{path}"]').first.click()

    page.goto(f"{BASE}/?mock=1")
    expect(page.get_by_role("img", name=re.compile("1 waiting, 4 running"))).to_be_visible()
    visit("/agents")
    page.get_by_role("row").filter(has_text="Failed").get_by_role("link").press("Enter")
    expect(page.get_by_role("log")).to_contain_text("Cache connection failed")
    expect(page.get_by_role("button", name="Pause")).to_have_count(0)
    page.get_by_role("link", name="Open current task").click()
    expect(page.locator(".react-flow__node")).to_have_count(2)
    expect(page.get_by_role("button", name="Pause")).to_be_visible()
    visit("/board")
    content = page.locator('[data-slot="page"]')
    expect(content.get_by_text("Offered to you")).to_be_visible()
    expect(content.locator(".question-indicator")).to_have_text("Needs you")
    visit("/inbox")
    decision = page.get_by_role("region", name="Decision", exact=True)
    for key, kind in [("offer", "Choice"), ("meet", "Approval"), ("blocked", "Written reply")]:
        expect(page.locator(f'a[href="/inbox/d-{key}"]')).to_contain_text(kind)
    visit("/inbox/d-meet")
    expect(decision).to_contain_text("Approval")
    expect(decision.get_by_role("textbox")).to_have_count(0)
    expect(decision.get_by_role("button", name="Confirm")).to_be_visible()
    expect(decision.get_by_role("button", name="Decline")).to_be_visible()
    visit("/inbox/d-blocked")
    expect(decision).to_contain_text("Written reply")
    page.get_by_placeholder("Type your answer").fill("Use navy.")
    page.get_by_role("button", name="Send", exact=True).click()
    visit("/inbox/d-offer")
    page.get_by_role("combobox", name="Delegate").click()
    page.get_by_role("option").filter(has_text="Aiko").click()
    visit("/board")
    expect(content.get_by_text("Offered to Aiko")).to_be_visible()
    expect(content.locator(".question-indicator")).to_have_count(0)
    visit("/agents")
    checkout = page.get_by_role("row").filter(has_text="Mobile checkout")
    expect(checkout).to_contain_text("Running")
    expect(checkout.get_by_role("img", name=re.compile("5 running"))).to_be_visible()
    visit("/")
    expect(page.get_by_role("img", name=re.compile("5 running"))).to_be_visible()


if __name__ == "__main__":
    if urlsplit(BASE).hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("Run execution checks only against a local frontend")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=os.getenv("PW_CHANNEL"))
        context = browser.new_context(viewport={"width": 1440, "height": 900}, reduced_motion="reduce")
        context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(BASE + "/") else route.abort())
        tab = context.new_page()
        tab.set_default_timeout(7500)
        errors = []
        tab.on("pageerror", lambda error: errors.append(str(error)))
        check_execution(tab)
        check_history_and_inactive_caches(tab)
        assert not errors, errors
        browser.close()
        print("Execution, share, history and inactive caches passed")
