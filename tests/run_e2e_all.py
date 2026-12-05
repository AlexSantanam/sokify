"""Runs all Sokify Playwright E2E scripts against a local ephemeral static server."""
import functools
import http.server
import socketserver
import subprocess
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def main():
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    base_url = f"http://127.0.0.1:{port}"
    print(f"[E2E Runner] Serving {ROOT} on {base_url}", flush=True)

    scripts = ["sim_cliente.py", "sim_tienda.py", "verify_kds_notify.py"]
    try:
        for s in scripts:
            script_path = Path(__file__).resolve().parent / s
            print(f"[E2E Runner] Running {s}...", flush=True)
            proc = subprocess.run(
                [sys.executable, str(script_path), base_url],
                cwd=str(ROOT),
                check=False,
            )
            if proc.returncode != 0:
                print(f"[E2E Runner] FAILED: {s} (exit {proc.returncode})", flush=True)
                sys.exit(proc.returncode)
        print("ALL_SOKIFY_PLAYWRIGHT_E2E_PASSED", flush=True)
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    main()
