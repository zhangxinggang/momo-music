"""Stage a verified momo-ai Windows runner for the Tauri installer."""
from pathlib import Path
import hashlib
import json
import os
import tempfile
import zipfile

root = Path(__file__).resolve().parents[1]
ai = root.parent / "momo-ai"
production = ai / "apps/skill-platform/dist/runtime/harness-production"
development = ai / "packages/momo-harness-runner/dist"
source = Path(os.environ.get("MOMO_HARNESS_DIR") or (production if production.is_dir() else development)).resolve()
target = root / "apps/desktop/src-tauri/resources/harness.zip"
if not (source / "runtime.json").exists():
    if target.exists():
        print("Using staged Harness runtime.")
        raise SystemExit(0)
    raise SystemExit("Set MOMO_HARNESS_DIR to a built momo-ai Windows runner.")
manifest = (source / "runtime.json").read_bytes()
info = json.loads(manifest)
if (info["platform"], info["arch"], info["coreVersion"]) != ("win32", "x64", "0.2.1-alpha.1"):
    raise SystemExit("Incompatible Harness platform, architecture or core version")
target.parent.mkdir(parents=True, exist_ok=True)
if target.exists():
    with zipfile.ZipFile(target) as archive:
        if archive.read("runtime.json") == manifest and archive.testzip() is None:
            print("Harness ready:", info["bundleId"])
            raise SystemExit(0)
with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as temp:
    staging = Path(temp.name)
try:
    with zipfile.ZipFile(staging, "w", zipfile.ZIP_DEFLATED, compresslevel=4) as archive:
        for name, digest in info["files"].items():
            path = (source / name).resolve()
            if not path.is_relative_to(source):
                raise ValueError("Invalid runtime path")
            data = path.read_bytes()
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError("Harness checksum mismatch: " + name)
            archive.writestr(name, data)
        archive.writestr("runtime.json", manifest)
    staging.replace(target)
finally:
    staging.unlink(missing_ok=True)
print("Packaged", info["bundleId"], target.stat().st_size, "bytes")
