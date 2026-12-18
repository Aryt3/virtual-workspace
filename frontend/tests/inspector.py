# /// script
# dependencies = ["playwright"]
# ///
"""Inspector, activity and draft regressions. Run with a local Vite dev server; see README.md."""

import os
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def check(page, origin):
    # Import the exact instance Vite loaded, including its HMR timestamp.
    clients = []
    page.on("request", lambda r: clients.append(r.url) if urlsplit(r.url).path == "/src/api/client.ts" else None)
    page.set_default_timeout(8000)
    page.goto(f"{origin}/tasks/t-checkout?mock=1")
    page.get_by_text("Sample data", exact=True).wait_for(state="attached")
    panel = page.get_by_role("complementary", name="Inspector")
    log = panel.get_by_role("log")
    answer = panel.get_by_role("textbox", name="Answer")
    lead = panel.get_by_role("textbox", name="Message the lead agent")
    back = panel.get_by_role("button", name="Back to the run")
    question = page.get_by_role("button", name="1 Needs you", exact=True)
    failed = page.get_by_role("button", name="1 Failed", exact=True)

    log.get_by_text("Contract tests", exact=True).wait_for()
    log.evaluate("el => el.scrollTop = 45")
    panel.get_by_role("button", name="Latest").wait_for()
    question.click()
    answer.fill("Use navy.")
    failed.click()
    expect(log).to_contain_text("expected integer")
    question.click()
    expect(answer).to_have_value("Use navy.")
    back.click()
    assert log.evaluate("el => el.scrollTop") == 45

    panel.get_by_role("tab", name="Details").click()
    failed.click()
    back.click()
    expect(panel.get_by_role("tab", name="Details")).to_have_attribute("aria-selected", "true")
    question.click()

    # Hold a mock acknowledgement until a follow-up exists; no real API calls.
    page.evaluate("""async url => {
      const {api} = await import(url);
      const original = api.runMessage;
      api.runMessage = (...args) => new Promise((resolve, reject) => {
        window.finishSend = (ok) => ok ? resolve(original(...args)) : reject(new Error('Mock failure'));
      });
    }""", clients[0])
    lead.fill("First message")
    lead.press("Enter")
    lead.fill("Next message")
    page.evaluate("finishSend(true)")
    panel.get_by_text("Sent to the lead agent").wait_for()
    expect(lead).to_have_value("Next message")
    lead.press("Enter")
    lead.fill("Unsent follow-up")
    page.evaluate("finishSend(false)")
    expect(panel.get_by_role("alert")).to_contain_text("Next message")
    panel.get_by_role("button", name="Retry").click()
    page.evaluate("finishSend(true)")
    panel.get_by_text("Sent to the lead agent").wait_for()
    expect(lead).to_have_value("Unsent follow-up")

    page.set_viewport_size({"width": 844, "height": 390})
    lead.fill("\n".join(str(i) for i in range(7)))
    for target in (lead, answer, panel.get_by_role("button", name="Send to the lead agent")):
        target.click(trial=True)
    assert lead.evaluate("el => el.scrollHeight > el.clientHeight")
    assert panel.evaluate("el => el.scrollWidth <= el.clientWidth")

    page.set_viewport_size({"width": 1366, "height": 600})
    page.goto(f"{origin}/shared/mock-t-checkout?mock=1")
    log.get_by_role("button", name="Visual QA").click()
    expect(panel).to_contain_text("Needs input")
    expect(panel.get_by_role("textbox")).to_have_count(0)

    page.goto(f"{origin}/tasks/t-pricing/runs/r-pricing-first?mock=1")
    expect(log).to_contain_text("Cache connection failed")
    expect(panel.get_by_role("textbox")).to_have_count(0)


if __name__ == "__main__":
    origin = os.getenv("VW_URL", "http://localhost:5173").rstrip("/")
    if urlsplit(origin).hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("Use a local Vite server")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=os.getenv("PW_CHANNEL") or None)
        context = browser.new_context(viewport={"width": 1366, "height": 600}, reduced_motion="reduce")
        context.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
        check(context.new_page(), origin)
        browser.close()
