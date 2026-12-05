"""Simulador Playwright Rol Cliente para Sokify (menu.html contra Firestore Emulator)."""
import json
import sys
import urllib.request
from playwright.sync_api import sync_playwright

BASE_URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000"
PROJECT_ID = "universo693-zoco"
FS_EMU = "http://127.0.0.1:8080"


def seed_doc(path: str, fields: dict):
    url = f"{FS_EMU}/v1/projects/{PROJECT_ID}/databases/(default)/documents/{path}"
    req = urllib.request.Request(
        url,
        data=json.dumps({"fields": fields}).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": "Bearer owner"},
        method="PATCH",
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode("utf-8"))


def main():
    # Seed test restaurant + category + dish in Firestore Emulator
    seed_doc(
        "restaurantes/cliente-test",
        {
            "nombre": {"stringValue": "Local Cliente Test"},
            "estado": {"stringValue": "activo_prueba_3_meses"},
            "ownerUids": {"arrayValue": {"values": [{"stringValue": "owner-test"}]}},
        },
    )
    seed_doc(
        "restaurantes/cliente-test/categorias/cat-1",
        {
            "id": {"stringValue": "burgers"},
            "nombre": {"stringValue": "Burgers"},
            "orden": {"integerValue": "1"},
        },
    )
    seed_doc(
        "restaurantes/cliente-test/platos/plato-1",
        {
            "id": {"integerValue": "101"},
            "name": {"stringValue": "Burger Test"},
            "desc": {"stringValue": "Doble cheddar"},
            "price": {"integerValue": "8990"},
            "cat": {"stringValue": "burgers"},
            "badge": {"stringValue": "Top"},
            "img": {"stringValue": "assets/zokify-avatar.png"},
            "disponible": {"booleanValue": True},
            "controlStock": {"booleanValue": True},
            "stock": {"integerValue": "10"},
            "orden": {"integerValue": "1"},
        },
    )

    target = f"{BASE_URL}/menu.html?r=cliente-test&emu=1"
    errors = []
    optional_404s = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 390, "height": 844})
        page.add_init_script(
            "document.addEventListener('DOMContentLoaded', () => { "
            "const s = document.createElement('style'); "
            "s.textContent = '.firebase-emulator-warning{display:none!important}'; "
            "document.head.appendChild(s); });"
        )
        page.on("pageerror", lambda err: errors.append(f"pageerror: {err}"))
        page.on(
            "response",
            lambda res: optional_404s.append(res.url)
            if res.status == 404 and "modo-dueno.js" in res.url
            else (errors.append(f"http_{res.status}: {res.url}") if res.status >= 400 and BASE_URL in res.url else None),
        )

        page.goto(target, wait_until="domcontentloaded", timeout=30000)
        page.wait_for_selector("#menuGrid button:has-text('Pedir')", timeout=10000)

        title = page.title()
        menu_items = page.locator("#menuGrid button").count()
        page.locator("#menuGrid button:has-text('Pedir')").first.click()
        page.wait_for_selector("button:has-text('Agregar a la Comanda')", state="visible", timeout=5000)
        page.locator("button:has-text('Agregar a la Comanda')").click()
        page.wait_for_timeout(400)

        cart_count = page.locator("#cartCountBadge").inner_text() if page.locator("#cartCountBadge").count() else "N/A"
        browser.close()

    print(
        f"ROLE=CLIENTE url={target} title={title!r} menu_controls={menu_items} "
        f"cart_badge={cart_count!r} page_errors={len(errors)} optional_404={len(optional_404s)}"
    )
    if errors:
        for e in errors[:5]:
            print("  ERR:", e)
        sys.exit(1)
    assert int(cart_count) >= 1, f"Expected cart_count >= 1, got {cart_count!r}"
    print("SIM_CLIENTE_E2E_PASSED")


if __name__ == "__main__":
    main()
