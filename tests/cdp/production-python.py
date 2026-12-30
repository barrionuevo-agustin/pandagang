import os
import sys
from importlib.metadata import version

from playwright.sync_api import sync_playwright


assert version("playwright") == "1.66.1"
endpoint, origin = sys.argv[1:]
headers = {"Authorization": f"Bearer {os.environ['PANDAGANG_TOKEN']}"}

with sync_playwright() as playwright:
    browser = playwright.chromium.connect_over_cdp(endpoint, headers=headers, timeout=5000)
    try:
        context = browser.new_context()
        try:
            page = context.new_page()
            response = page.goto(origin + "/redirect", wait_until="domcontentloaded", timeout=5000)
            assert response is not None and response.status == 200
            assert page.url == origin + "/"
            assert page.locator('#catalog[data-ready="true"]').text_content(timeout=3000) == "bamboo, fern"
        finally:
            context.close()
    finally:
        browser.close()
