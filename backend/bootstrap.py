"""Start the backend from either a development venv or a staged runtime."""
import os
import sys
from pathlib import Path

root = Path(__file__).resolve().parent
sys.path[:0] = [str(root), str(root / "vendor")]
monty = root / ("monty.exe" if sys.platform == "win32" else "monty")
if monty.is_file():
    os.environ["MONTY_BIN"] = str(monty)

from local_backend.rpc import serve

if __name__ == "__main__":
    serve()
