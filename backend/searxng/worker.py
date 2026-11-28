"""Run SearXNG's JSON search endpoint in-process without a web server."""
import json
import os
import secrets
import shutil
import sys
import tempfile
from contextlib import redirect_stdout
from pathlib import Path


def main() -> None:
    root = Path(__file__).resolve().parent
    sys.path[:0] = [str(root), str(root / "vendor")]
    query = sys.stdin.read()

    scratch = Path(sys.argv[1])
    # SearXNG derives its SQLite cache paths from tempfile.gettempdir().
    tempfile.tempdir = str(scratch)
    settings = scratch / "settings.yml"
    shutil.copyfile(root / "settings.yml", settings)
    os.environ["SEARXNG_SETTINGS_PATH"] = str(settings)
    os.environ["SEARXNG_SECRET"] = secrets.token_hex(32)
    with redirect_stdout(sys.stderr):
        from searx.webapp import application

        response = application.test_client().post(
            "/search",
            data={"q": query, "format": "json", "categories": "general"},
            headers={"X-Real-IP": "127.0.0.1"},
        )
    payload = response.get_json(silent=True)
    if query == "" and response.status_code == 400 and payload == {"error": "No query"}:
        print(json.dumps({"ready": True}))
    elif response.status_code == 200 and isinstance(payload, dict):
        print(json.dumps(payload))
    else:
        raise RuntimeError(f"SearXNG returned HTTP {response.status_code}")


if __name__ == "__main__":
    main()
