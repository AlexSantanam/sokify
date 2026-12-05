"""E2E verification of KDS sound + Web Notification alerts against Firebase Emulator."""
import json
import sys
import time
import urllib.request
from playwright.sync_api import sync_playwright

BASE_URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000"
PROJECT_ID = "universo693-zoco"
AUTH_EMU = "http://127.0.0.1:9099"
FS_EMU = "http://127.0.0.1:8080"


def post_json(url: str, payload: dict, headers: dict | None = None) -> dict:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", **(headers or {})},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode("utf-8"))


def patch_fs_doc(path: str, fields: dict):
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
    email = f"kds-owner-{int(time.time())}@zokify.test"
    password = "TestPassword123!"
    signup = post_json(
        f"{AUTH_EMU}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key",
        {"email": email, "password": password, "returnSecureToken": True},
    )
    uid = signup["localId"]

    # Seed restaurant owned by uid + 1 baseline order (bypassing rules with Bearer owner)
    patch_fs_doc(
        "restaurantes/kds-test",
        {
            "nombre": {"stringValue": "Local KDS Test"},
            "ownerUids": {"arrayValue": {"values": [{"stringValue": uid}]}},
            "estado": {"stringValue": "activo_prueba_3_meses"},
            "pinCocina": {"stringValue": "1234"},
        },
    )
    patch_fs_doc(
        "restaurantes/kds-test/pedidos/ord-seed-1",
        {
            "id": {"stringValue": "CMD-100"},
            "status": {"stringValue": "cocina"},
            "type": {"stringValue": "mesa"},
            "table": {"stringValue": "Mesa #01"},
            "customer": {"stringValue": "Cliente Seed"},
            "total": {"integerValue": "7990"},
            "payment": {"stringValue": "Efectivo"},
            "items": {
                "arrayValue": {
                    "values": [
                        {
                            "mapValue": {
                                "fields": {
                                    "name": {"stringValue": "Burger KDS"},
                                    "qty": {"integerValue": "1"},
                                    "price": {"integerValue": "7990"},
                                    "cat": {"stringValue": "burgers"},
                                }
                            }
                        }
                    ]
                }
            },
            "createdAt": {"timestampValue": "2026-12-03T16:00:00Z"},
        },
    )

    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(
            viewport={"width": 1280, "height": 800},
            permissions=["notifications"],
        )
        page = context.new_page()
        page.on("pageerror", lambda err: errors.append(f"pageerror: {err}"))

        # Spy on Notification + playKitchenChime
        page.add_init_script(
            """
            window.__testSpies = { notifications: [], chimes: 0 };
            const OrigNotif = window.Notification;
            window.Notification = function(title, opts) {
                window.__testSpies.notifications.push({ title, body: opts?.body || '' });
                return { close() {} };
            };
            window.Notification.permission = 'granted';
            window.Notification.requestPermission = async () => 'granted';
            """
        )

        page.goto(f"{BASE_URL}/cocina.html?r=kds-test&emu=1", wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(1200)

        # Sign in via Firebase Auth Emulator inside the browser so onSnapshot has owner read auth
        page.evaluate(
            f"""async () => {{
                await firebase.auth().signInWithEmailAndPassword({json.dumps(email)}, {json.dumps(password)});
            }}"""
        )
        page.wait_for_selector("text=CMD-100", timeout=10000)

        # Wrap playKitchenChime + notifyNewOrder after page functions are defined
        page.evaluate(
            """() => {
                const origChime = window.playKitchenChime;
                window.playKitchenChime = function(...args) {
                    window.__testSpies.chimes += 1;
                    return origChime.apply(this, args);
                };
                if (navigator.serviceWorker && navigator.serviceWorker.ready) {
                    // Intercept SW showNotification too if SW is active
                }
                const origNotify = window.notifyNewOrder;
                window.notifyNewOrder = function(order) {
                    window.__testSpies.notifications.push({ fn: true, id: order?.id || '', total: order?.total || 0 });
                    return origNotify.apply(this, arguments);
                };
            }"""
        )

        # Inject a brand-new incoming order ('nuevo') into Firestore Emulator
        patch_fs_doc(
            "restaurantes/kds-test/pedidos/ord-live-2",
            {
                "id": {"stringValue": "CMD-999"},
                "status": {"stringValue": "nuevo"},
                "type": {"stringValue": "delivery"},
                "customer": {"stringValue": "Cliente Push Test"},
                "total": {"integerValue": "15900"},
                "payment": {"stringValue": "Webpay"},
                "items": {
                "arrayValue": {
                    "values": [
                        {
                            "mapValue": {
                                "fields": {
                                    "name": {"stringValue": "Burger KDS"},
                                    "qty": {"integerValue": "1"},
                                    "price": {"integerValue": "7990"},
                                    "cat": {"stringValue": "burgers"},
                                }
                            }
                        }
                    ]
                }
            },
                "createdAt": {"timestampValue": "2026-12-03T16:40:00Z"},
            },
        )

        page.wait_for_selector("text=CMD-999", timeout=10000)
        page.wait_for_timeout(500)
        spies = page.evaluate("window.__testSpies")
        browser.close()

    print(f"KDS_E2E_RESULT spies={json.dumps(spies)} page_errors={len(errors)}")
    assert not errors, f"Unexpected page errors: {errors}"
    assert spies["chimes"] >= 1, f"Expected playKitchenChime >= 1, got {spies}"
    assert len(spies["notifications"]) >= 1, f"Expected notifyNewOrder >= 1, got {spies}"
    print("KDS_PUSH_AND_CHIME_E2E_PASSED")


if __name__ == "__main__":
    main()
