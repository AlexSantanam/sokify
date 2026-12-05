"""Simulador Playwright Rol Usuario-Tienda para Sokify (panel.html y cocina.html)."""
import sys
from playwright.sync_api import sync_playwright

BASE_URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000"


def main():
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        page.on("pageerror", lambda err: errors.append(f"pageerror: {err}"))
        page.on("console", lambda msg: errors.append(f"console.error: {msg.text}") if msg.type == "error" else None)

        # 1. Panel del restaurante contra Emulador (?emu=1)
        page.goto(f"{BASE_URL}/panel.html?r=local-a&emu=1", wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(1500)
        has_pedidos_tab = page.locator("#tab-pedidos").count() > 0
        has_modal_planes = page.locator("#modalPlanesSuscripcion").count() > 0
        has_panel_notify = page.evaluate("typeof playKitchenChime === 'function' && typeof notifyNewOrder === 'function'")

        # 2. Cocina KDS contra Emulador (?emu=1)
        page.goto(f"{BASE_URL}/cocina.html?r=local-a&emu=1", wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(1500)
        has_kds_col = page.locator("#colCocina").count() > 0
        has_kds_notify = page.evaluate("typeof playKitchenChime === 'function' && typeof notifyNewOrder === 'function'")

        print(
            f"ROLE=TIENDA base={BASE_URL} panel_pedidos={has_pedidos_tab} modal_planes={has_modal_planes} "
            f"panel_notify={has_panel_notify} kds_cocina={has_kds_col} kds_notify={has_kds_notify} errors={len(errors)}"
        )
        if errors:
            for e in errors[:5]:
                print("  ERR:", e)
            sys.exit(1)
        assert has_pedidos_tab and has_modal_planes and has_panel_notify and has_kds_col and has_kds_notify
        browser.close()


if __name__ == "__main__":
    main()
