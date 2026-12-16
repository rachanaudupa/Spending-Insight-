"""End-to-end check in a real browser (developer use).

Run:  pip install playwright && python tests/e2e_browser.py
Serves the app on 127.0.0.1, drives it with Chrome in iPhone mode, and checks
security behaviour: no outside requests, data unreadable at rest, offline
start-up, auto-lock, backup and restore.
"""
import functools
import http.server
import json
import os
import sys
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PW = "correct horse battery"
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")


def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass

    handler = functools.partial(Quiet, directory=str(ROOT))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}/"


def main():
    srv, url = serve()
    origin = url.rstrip("/")
    outside = []
    results = []

    def check(name, cond):
        results.append((name, bool(cond)))
        print(("PASS " if cond else "FAIL ") + name)

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        iphone = p.devices["iPhone 13"]
        iphone = {k: v for k, v in iphone.items() if k != "default_browser_type"}
        ctx = browser.new_context(**iphone, accept_downloads=True)
        # Any outside request that actually completed would be a leak. (The test
        # itself deliberately *tries* two outside requests below, which must fail.)
        is_outside = lambda r: not r.url.startswith((origin, "blob:", "data:"))
        ctx.on("requestfinished", lambda r: outside.append(r.url) if is_outside(r) else None)
        ctx.on("request", lambda r: outside.append(r.url) if is_outside(r) and "example.com" not in r.url else None)
        page = ctx.new_page()
        console_errors = []
        page.on("pageerror", lambda e: console_errors.append(str(e)))

        page.goto(url)
        expect(page.locator("#view-setup")).to_be_visible()
        check("install banner shown when opened in the browser, not from Home Screen", page.locator("#install-banner").is_visible())

        page.fill("#setup-pw", "short")
        page.fill("#setup-pw2", "short")
        page.click("#setup-form button[type=submit]")
        check("short password refused", page.locator("#view-setup").is_visible())

        page.fill("#setup-pw", PW)
        page.fill("#setup-pw2", PW)
        page.click("#setup-form button[type=submit]")
        expect(page.locator("#view-app")).to_be_visible(timeout=20000)
        check("vault created and unlocked, home asks for a first statement", "add your first statement" in page.locator("#h-sentence").inner_text().lower())

        stored = page.evaluate("""() => new Promise((res) => {
            const r = indexedDB.open('spending-insights');
            r.onsuccess = () => { const t = r.result.transaction('vault').objectStore('vault').getAll();
              t.onsuccess = () => res(JSON.stringify(t.result)); };
        })""")
        check("stored data is encrypted (no account names, no password)", "Monzo" not in stored and PW not in stored and "ct" in stored)

        blocked = page.evaluate("""async () => {
            try { await fetch('https://example.com/'); return 'reached'; } catch (e) { return 'blocked'; } }""")
        check("page cannot contact other websites (fetch blocked)", blocked == "blocked")
        blocked_img = page.evaluate("""() => new Promise((res) => { const i = new Image();
            i.onload = () => res('loaded'); i.onerror = () => res('blocked'); i.src = 'https://example.com/x.png'; })""")
        check("page cannot load outside images (a common data-leak trick)", blocked_img == "blocked")

        # Lock / unlock
        page.click("#lock-btn")
        expect(page.locator("#view-unlock")).to_be_visible()
        page.fill("#unlock-pw", "wrong password!!")
        page.click("#unlock-form button[type=submit]")
        expect(page.locator("#unlock-error")).to_have_text("Wrong password.", timeout=20000)
        check("wrong password refused", page.locator("#view-unlock").is_visible())
        page.fill("#unlock-pw", PW)
        page.click("#unlock-form button[type=submit]")
        expect(page.locator("#view-app")).to_be_visible(timeout=20000)
        check("correct password unlocks", True)

        # Add statements
        fixtures = ROOT / "tests" / "fixtures"
        for acct, f, n in [("monzo", "monzo.csv", 7), ("lloyds", "lloyds.csv", 5), ("capital-one", "capitalone.csv", 4)]:
            page.click("#add-btn")
            page.select_option("#imp-account", acct)
            page.set_input_files("#imp-file", str(fixtures / f))
            expect(page.locator("#imp-preview")).to_be_visible()
            expect(page.locator("#imp-confirm")).to_have_text(f"Add {n} transactions")
            page.click("#imp-confirm")
            expect(page.locator("#imp-done")).to_be_visible()
        check("three statements added", "Added 4" in page.locator("#imp-done-text").inner_text())

        page.click("#add-btn")
        page.click("#imp-another")
        page.select_option("#imp-account", "lloyds")
        page.set_input_files("#imp-file", str(fixtures / "lloyds.csv"))
        expect(page.locator("#imp-confirm")).to_have_text("Nothing new to add")
        check("adding the same statement again adds nothing", page.locator("#imp-confirm").is_disabled())
        page.click("#imp-cancel")

        page.select_option("#imp-account", "lloyds")
        page.set_input_files("#imp-file", str(fixtures / "monzo.csv"))
        expect(page.locator("#imp-error")).to_contain_text("Monzo")
        check("wrong account choice is caught", True)

        page.click("[data-tab=home]")
        page.wait_for_timeout(900)
        # The plain view comes first; everything else is behind "Show more details".
        check("home: plain sentence of what came in and went out", "came in and you spent" in page.locator("#h-sentence").inner_text())
        check("home: extra details hidden until asked for", page.locator("#home-more").is_hidden())
        check("home: rent & bills line shown", "Rent & bills" in page.locator("#h-rows").inner_text())
        check("home: card payoff and own transfers kept out of spending", "Moved between accounts" in page.locator("#h-moves").inner_text())
        page.locator("#h-rows .plain-row").first.click()
        check("home: tapping a line shows its payments", page.locator("#h-rows .plain-items").first.is_visible())
        print("  bank:", page.locator("#bank-card").inner_text().replace("\n", " | "))
        check("home: bank card shows Lloyds, Monzo and pots", all(x in page.locator("#bank-lines").inner_text() for x in ["Lloyds", "Monzo", "Wedding pot"]))
        page.once("dialog", lambda d: d.accept("1.55"))
        page.locator("#bank-lines .bank-line", has_text="Lloyds").click()
        page.wait_for_timeout(300)
        page.once("dialog", lambda d: d.accept("525"))
        page.locator("#bank-lines .bank-line", has_text="Monzo").click()
        page.wait_for_timeout(300)
        bank = page.locator("#bank-lines").inner_text()
        check("home: typed balances land on the right lines", "Lloyds\n£1.55" in bank and "Monzo\n£525.00" in bank)
        check("home: no Left over figure that clashes with the bank", page.locator("#h-left-row").count() == 0)
        page.locator("#h-in-row .plain-row").click()
        print("  in:", page.locator("#h-in-row").inner_text().replace("\n", " | "))
        check("home: tapping Came in shows the money that came in", "ACME" in page.locator("#h-in-row").inner_text().upper())
        page.screenshot(path="/tmp/shot-plain.png", full_page=True)
        page.locator("#h-rows .plain-row").first.click()
        page.click("#more-btn")
        expect(page.locator("#home-more")).to_be_visible()
        check("home: Lloyds balance is the one you typed", "£1.55" in page.locator("#money-list").inner_text())
        check("home: never asks to type balances", page.locator("#setup-balances").count() == 0)
        page.wait_for_timeout(900)
        money = page.locator("#money-total").inner_text(); print("  money:", money, "| owe:", page.locator("#owe-total").inner_text(), "| savings:", page.locator("#save-total").inner_text(), "| week:", page.locator("#hero-big").inner_text())
        check("home 1: balances as typed", money == "£527")
        page.click("#blk-money")
        check("home 1: tap shows each account", page.locator("#money-list").is_visible() and "Lloyds" in page.locator("#money-list").inner_text())
        check("home: money score out of 100", 0 <= int(page.locator("#score-num").inner_text()) <= 100)
        check("home: wedding countdown in days", int(page.locator("#wed-days").inner_text()) > 0)
        check("home: payday forecast", "on payday" in page.locator("#predict").inner_text())
        check("home: today's tip", len(page.locator("#tip").inner_text()) > 10)
        check("home: big ring drawn", page.locator("#hero-ring svg circle").count() >= 3)
        # Stories
        page.click("#open-stories")
        expect(page.locator("#stories")).to_be_visible()
        page.wait_for_timeout(600)
        page.screenshot(path="/tmp/shot-story.png")
        k1 = page.locator("#story .s-kicker").inner_text()
        page.mouse.click(300, 400)
        page.wait_for_timeout(300)
        check("stories: tap moves to the next card", page.locator("#story .s-kicker").inner_text() != k1)
        page.click("#story-close")
        expect(page.locator("#stories")).to_be_hidden()
        check("home 2: what you owe, with the loan", "Education loan" in page.locator("#owe-list").inner_text())
        check("home 3: savings from pot transfers, no typing", page.locator("#save-total").inner_text() == "£500")
        page.click("#blk-save")
        expect(page.locator("#info")).to_be_visible()
        check("tapping savings shows the wedding pot transfers", "Monzo wedding pot" in page.locator("#info-body").inner_text() and "Wedding pot" in page.locator("#info-body").inner_text())
        page.click("#info-close")
        expect(page.locator("#info")).to_be_hidden()
        check("home 4: safe to spend this week", page.locator("#hero-big").inner_text().startswith(("£", "-£")))
        page.click("#blk-week")
        check("home 4: tap shows the week by category", page.locator("#week-groups .group-row").count() >= 3)
        page.click("#blk-week")
        check("home: coming up shows a card payment", page.locator("#bills-list li").count() >= 1)
        page.screenshot(path="/tmp/shot-home.png", full_page=True)

        # Quick sort (only shown when something is unsorted)
        if page.locator("#nudges .sort").count():
            page.locator("#nudges .sort button").click()
            expect(page.locator("#sorter")).to_be_visible()
            before_n = page.locator("#sort-count").inner_text()
            page.screenshot(path="/tmp/shot-sort.png")
            page.locator("#sort-chips button").first.click()
            page.wait_for_timeout(400)
            check("quick sort moves to the next payment", page.locator("#sort-count").inner_text() != before_n)
            page.click("#sort-close")
            expect(page.locator("#sorter")).to_be_hidden()

        # Klarna nudge on Home
        check("Klarna payment in Lloyds is offered as a Pay in 3", page.locator("#nudges .klarna").count() >= 1)
        page.locator("#nudges .klarna button", has_text="Yes, add it").first.click()
        expect(page.locator("#nudges .klarna")).to_have_count(0)
        check("Klarna plan added with one tap", True)

        # Tap a category to see its items
        page.click("#blk-week")
        page.locator("#week-groups .group-row").first.click()
        expect(page.locator("#tab-tx")).to_be_visible()
        check("tapping a category opens its items", "this week" in page.locator("#tx-title").inner_text())
        page.click("#tx-back")
        expect(page.locator("#tab-home")).to_be_visible()

        # Months
        page.click("[data-tab=months]")
        check("months: 5 categories compared", page.locator("#mo-groups .group-row").count() == 5)
        check("months: flow from pay into categories", page.locator("#flow path").count() >= 2)
        check("months: where kept shown right in the tab", "Lloyds went" in page.locator("#mo-kept-body").inner_text() and "not a bank balance" in page.locator("#mo-kept-body").inner_text())
        page.click("#mo-kept-box")
        expect(page.locator("#info")).to_be_visible()
        page.wait_for_timeout(400)
        page.screenshot(path="/tmp/shot-kept.png")
        check("tapping Left over shows the breakdown", "Lloyds went" in page.locator("#info-body").inner_text() and "Moved into Monzo pots" in page.locator("#info-body").inner_text())
        page.click("#info-close")
        expect(page.locator("#info")).to_be_hidden()
        page.screenshot(path="/tmp/shot-months.png", full_page=True)
        if not page.locator("#m-prev").is_disabled():
            before = page.locator("#mo-title").inner_text()
            page.click("#m-prev")
            print("  months:", before, "->", page.locator("#mo-title").inner_text(), page.locator("#mo-sub").inner_text())
            check("month switcher goes back", page.locator("#mo-title").inner_text() != before)
            page.click("#m-next")

        # Plan: next step only
        page.click("[data-tab=advice]")
        first = page.locator("#next-step .step-title").inner_text()
        print("  next step:", first)
        check("plan shows one next step", page.locator("#next-step .step-title").count() == 1)
        check("plan shows top 3 leaks at most", 1 <= page.locator("#leaks li").count() <= 3)
        page.screenshot(path="/tmp/shot-plan.png", full_page=True)
        page.locator("#next-step button", has_text="Done").click()
        expect(page.locator("#next-step .step-title")).not_to_have_text(first)
        check("marking a step done shows the next one", True)

        # Details in Settings
        page.click("#settings-btn")
        page.evaluate("t => { for (const d of document.querySelectorAll('#tab-settings details.fold')) if (d.querySelector('summary').textContent.includes(t)) d.open = true; }", "Goals")
        expect(page.locator("#goal-body")).to_contain_text("by 1 Feb 2027")
        check("settings details show the wedding goal", "6,000" in page.locator("#goal-body").inner_text())
        page.evaluate("t => { for (const d of document.querySelectorAll('#tab-settings details.fold')) if (d.querySelector('summary').textContent.includes(t)) d.open = true; }", "What you owe")
        page.locator("#plan-add summary").click()
        page.fill("#plan-name", "Emirates")
        page.fill("#plan-total", "614.48")
        page.fill("#plan-first", "2026-10-01")
        page.click("#plan-save")
        expect(page.locator("#plans-box")).to_contain_text("Emirates · £614.48")
        check("Klarna plan can be added by hand", "£204.83" in page.locator("#plans-box").inner_text())
        check("Klarna shows in what you owe", "left to pay on your Klarna plans" in page.locator("#owe-body").inner_text())
        page.evaluate("t => { for (const d of document.querySelectorAll('#tab-settings details.fold')) if (d.querySelector('summary').textContent.includes(t)) d.open = true; }", "Goals")
        page.locator("#goal-edit summary").click()
        page.fill("#goal-saved", "500")
        page.click("#goal-save")
        expect(page.locator("#goal-body")).to_contain_text("£500 in the wedding pot")
        check("goal can be updated", True)
        page.click("[data-tab=home]")
        check("home: Klarna Emirates shows in coming up", "Emirates" in page.locator("#bills-list").inner_text())

        # All transactions (from Settings > Accounts)
        page.click("#settings-btn")
        page.evaluate("t => { for (const d of document.querySelectorAll('#tab-settings details.fold')) if (d.querySelector('summary').textContent.includes(t)) d.open = true; }", "Accounts")
        page.click("#all-tx-btn")
        check("all transactions list shows all 16", page.locator("#tx-list > li").count() == 16)
        page.fill("#tx-search", "costa")
        check("search works", page.locator("#tx-list > li").count() == 2)
        page.fill("#tx-search", "boots")
        page.locator("#tx-list select").first.select_option("Other")
        page.fill("#tx-search", "")
        tx_text = page.locator("#tx-list").inner_text()
        check("card and account numbers are hidden", "4929123412341234" not in tx_text and "****1234" in tx_text)
        # Delete a statement and add it again
        page.click("#add-btn")
        cap = page.locator("#stmt-list button[aria-label='Delete all Capital One transactions']")
        cap.click(); cap.click()
        expect(page.locator("#stmt-list")).to_contain_text("nothing added yet")
        page.click("#imp-another") if page.locator("#imp-another").is_visible() else None
        page.select_option("#imp-account", "capital-one")
        page.set_input_files("#imp-file", str(fixtures / "capitalone.csv"))
        expect(page.locator("#imp-confirm")).to_have_text("Add 4 transactions")
        page.click("#imp-cancel")
        check("a statement can be deleted and added again", True)

        # Capital One PDF statement instead
        page.select_option("#imp-account", "capital-one")
        page.set_input_files("#imp-file", str(fixtures / "capitalone.pdf"))
        expect(page.locator("#imp-preview")).to_be_visible(timeout=30000)
        print("  pdf summary:", page.locator("#imp-summary").inner_text())
        check("PDF statement read: 5 transactions and the balance", "5 transactions" in page.locator("#imp-summary").inner_text() and "£1,234.56" in page.locator("#imp-summary").inner_text())
        page.click("#imp-confirm")
        expect(page.locator("#imp-done")).to_be_visible()
        page.click("#settings-btn")
        expect(page.locator("#owe-body")).to_contain_text("£1,234.56")
        check("What you owe shows the Capital One balance", True)
        page.click("#settings-btn")
        page.evaluate("t => { for (const d of document.querySelectorAll('#tab-settings details.fold')) if (d.querySelector('summary').textContent.includes(t)) d.open = true; }", "Accounts")
        page.click("#all-tx-btn")
        page.fill("#tx-search", "emirates")
        check("PDF purchases appear as spending", "-£614.49" in page.locator("#tx-list").inner_text())
        page.fill("#tx-search", "")

        stored2 = page.evaluate("""() => new Promise((res) => {
            const r = indexedDB.open('spending-insights');
            r.onsuccess = () => { const t = r.result.transaction('vault').objectStore('vault').getAll();
              t.onsuccess = () => res(JSON.stringify(t.result)); };
        })""")
        check("imported transactions are stored encrypted", "Tesco" not in stored2 and "COSTA" not in stored2)

        # Backup
        page.click("#settings-btn")
        with page.expect_download() as dl:
            page.click("#backup-btn")
        backup_path = Path(tempfile.mkdtemp()) / "backup.json"
        dl.value.save_as(backup_path)
        backup = backup_path.read_text()
        check("backup file is encrypted", "Monzo" not in backup and "Tesco" not in backup and json.loads(backup)["format"] == "spending-insights-vault")

        # Offline start-up (service worker)
        page.evaluate("async () => { await navigator.serviceWorker.ready; }")
        page.wait_for_function("navigator.serviceWorker.controller !== null", timeout=20000)
        ctx.set_offline(True)
        page.reload()
        expect(page.locator("#view-unlock")).to_be_visible(timeout=20000)
        page.fill("#unlock-pw", PW)
        page.click("#unlock-form button[type=submit]")
        expect(page.locator("#view-app")).to_be_visible(timeout=20000)
        check("app opens and unlocks with no internet", True)
        page.wait_for_timeout(1500)
        check("home opens on the plain view, no pop-ups", page.locator("#stories").is_hidden() and page.locator("#plain-card").is_visible())
        ctx.set_offline(False)

        # Auto-lock after leaving the app ("Immediately" setting)
        page.click("#settings-btn")
        page.select_option("#bg-lock", "0")
        expect(page.locator("#lock-saved")).to_have_text("Saved")
        page.evaluate("""() => { Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true});
                                document.dispatchEvent(new Event('visibilitychange')); }""")
        expect(page.locator("#view-unlock")).to_be_visible(timeout=10000)
        expect(page.locator("#unlock-reason")).not_to_be_empty()
        check("locks when you leave the app", "left the app" in page.locator("#unlock-reason").inner_text())
        ctx.close()

        # Idle auto-lock with a fake clock
        ctx2 = browser.new_context(**iphone)
        page2 = ctx2.new_page()
        page2.clock.install()
        page2.goto(url)
        page2.fill("#setup-pw", PW)
        page2.fill("#setup-pw2", PW)
        page2.click("#setup-form button[type=submit]")
        expect(page2.locator("#view-app")).to_be_visible(timeout=20000)
        page2.clock.run_for(4 * 60_000)
        check("still unlocked after 4 minutes idle", page2.locator("#view-app").is_visible())
        page2.clock.run_for(2 * 60_000)
        expect(page2.locator("#view-unlock")).to_be_visible(timeout=10000)
        check("auto-locks after 5 minutes idle (default)", "no activity" in page2.locator("#unlock-reason").inner_text())
        ctx2.close()

        # Restore on a "new phone"
        ctx3 = browser.new_context(**iphone)
        page3 = ctx3.new_page()
        page3.goto(url)
        page3.click("#show-restore")
        page3.set_input_files("#restore-file", str(backup_path))
        page3.fill("#restore-pw", "wrong password!!")
        page3.click("#restore-form button[type=submit]")
        expect(page3.locator("#restore-error")).not_to_be_empty(timeout=20000)
        page3.fill("#restore-pw", PW)
        page3.click("#restore-form button[type=submit]")
        expect(page3.locator("#view-app")).to_be_visible(timeout=20000)
        page3.wait_for_timeout(900)
        if page3.locator("#stories").is_visible():
            page3.click("#story-close")
            expect(page3.locator("#stories")).to_be_hidden()
        page3.click("#settings-btn")
        page3.evaluate("t => { for (const d of document.querySelectorAll('#tab-settings details.fold')) if (d.querySelector('summary').textContent.includes(t)) d.open = true; }", "Accounts")
        check("backup restores on a new device, with transactions", "17 transactions" in page3.locator("#tx-count").inner_text())
        page3.click("#add-btn")
        page3.select_option("#imp-account", "lloyds")
        page3.set_input_files("#imp-file", str(ROOT / "tests" / "fixtures" / "lloyds.pdf"))
        expect(page3.locator("#imp-preview")).to_be_visible(timeout=30000)
        summ = page3.locator("#imp-summary").inner_text()
        print("  lloyds pdf:", summ)
        check("Lloyds PDF read with money in/out from the balance", "5 transactions" in summ and "money in £2,500.00" in summ and "Money out £1,149.00" in summ)
        ctx3.close()

        # Face ID (passkey with PRF), using Chrome's virtual authenticator
        ctx4 = browser.new_context(**iphone)
        page4 = ctx4.new_page()
        cdp = ctx4.new_cdp_session(page4)
        cdp.send("WebAuthn.enable")
        cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
            "protocol": "ctap2", "ctap2Version": "ctap2_1", "transport": "internal", "hasResidentKey": True,
            "hasUserVerification": True, "isUserVerified": True, "hasPrf": True, "automaticPresenceSimulation": True}})
        local = url.replace("127.0.0.1", "localhost")
        page4.goto(local)
        page4.fill("#setup-pw", PW)
        page4.fill("#setup-pw2", PW)
        page4.click("#setup-form button[type=submit]")
        expect(page4.locator("#view-app")).to_be_visible(timeout=20000)
        page4.click("#settings-btn")
        page4.fill("#bio-pw", "wrong password!!")
        page4.click("#bio-on")
        expect(page4.locator("#bio-error")).not_to_be_empty(timeout=20000)
        check("Face ID needs the right password to turn on", page4.locator("#bio-off").is_visible())
        page4.fill("#bio-pw", PW)
        page4.click("#bio-on")
        expect(page4.locator("#bio-on-box")).to_be_visible(timeout=20000)
        check("Face ID turned on", True)
        page4.click("#lock-btn")
        expect(page4.locator("#bio-unlock")).to_be_visible(timeout=10000)
        page4.click("#bio-unlock")
        expect(page4.locator("#view-app")).to_be_visible(timeout=20000)
        check("Face ID unlocks the app", True)
        page4.click("#lock-btn")
        page4.fill("#unlock-pw", PW)
        page4.click("#unlock-form button[type=submit]")
        expect(page4.locator("#view-app")).to_be_visible(timeout=20000)
        check("password still works with Face ID on", True)
        ctx4.close()

        check("no requests to any outside website during the whole test", not outside)
        check("no JavaScript errors", not console_errors)
        if outside:
            print("  outside requests:", outside)
        if console_errors:
            print("  errors:", console_errors)
        browser.close()
    srv.shutdown()
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
