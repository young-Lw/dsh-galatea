"""Compatibility entry point for the shared runtime worker."""
from pathlib import Path
import runpy

_worker = Path(__file__).resolve().parents[1] / "packages/dsh-social-runtime/cosy-preview.py"
if __name__ == "__main__":
    runpy.run_path(str(_worker), run_name="__main__")
else:
    _module = runpy.run_path(str(_worker))
    configure, target_text, render = (_module[name] for name in ("configure", "target_text", "render"))