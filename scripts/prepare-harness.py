"""Package the Windows runner and provider policy from the linked @momo/harness."""
from pathlib import Path
import hashlib
import json
import os
import tempfile
import zipfile

root = Path(__file__).resolve().parents[1]
package = (root / "apps/desktop/node_modules/@momo/harness").resolve()
if not (package / "core-lock.json").is_file():
    raise SystemExit("Install dependencies with ../momo-base available, then run pnpm install.")
lock = json.loads((package / "core-lock.json").read_bytes())
override = os.environ.get("MOMO_HARNESS_DIR")
source = Path(override or package / "dist").resolve()
target = root / "apps/desktop/src-tauri/resources/harness.zip"


def parse_manifest(data):
    info = json.loads(data)
    if not isinstance(info, dict):
        raise ValueError("Invalid Harness manifest")
    platform, arch, core = (info.get(key, "?") for key in ("platform", "arch", "coreVersion"))
    if (platform, arch, core) != ("win32", "x64", lock["version"]):
        raise ValueError(f"got {platform}/{arch} core {core}, expected win32/x64 core {lock['version']}")
    if info.get("adapterVersion") != lock["adapterVersion"] or info.get("hostProtocolRange") != "1.x":
        raise ValueError("Incompatible momo-base adapter")
    if not info.get("bundleId") or not isinstance(info.get("files"), dict) or not info["files"]:
        raise ValueError("Missing Harness bundle ID or file list")
    for plugin in ("momo-host-bridge/index.mjs", "momo-host-bridge/model-policy.mjs", "momo-model-credentials/index.mjs"):
        name = "plugins/" + plugin
        verify_file(name, (package / name).read_bytes(), info["files"].get(name))
    return info


def verify_file(name, data, digest):
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Harness checksum mismatch: " + name)


def prepare_source():
    runtime = source / "runtime.json"
    try:
        manifest = runtime.read_bytes()
        info = parse_manifest(manifest)
    except (FileNotFoundError, ValueError) as error:
        problem = f"Cannot use Harness at {runtime}: {error}. Run pnpm harness:build in ../momo-base."
        if override or not target.is_file():
            raise SystemExit(problem)
        manifest = info = None

    if target.is_file():
        try:
            with zipfile.ZipFile(target) as archive:
                cached = archive.read("runtime.json")
                staged = parse_manifest(cached)
                if manifest and cached != manifest:
                    return manifest, info
                files = staged["files"]
                if set(archive.namelist()) != set(files) | {"runtime.json"}:
                    raise ValueError("Staged Harness file list mismatch")
                for name, digest in files.items():
                    verify_file(name, archive.read(name), digest)
                print("Harness ready:" if cached == manifest else "Using staged Harness:", staged["bundleId"])
                raise SystemExit(0)
        except (zipfile.BadZipFile, KeyError, ValueError) as error:
            if info is None:
                raise SystemExit(f"{problem} Invalid staged Harness: {error}.")
    return manifest, info


manifest, info = prepare_source()
target.parent.mkdir(parents=True, exist_ok=True)
with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as temp:
    staging = Path(temp.name)
try:
    with zipfile.ZipFile(staging, "w", zipfile.ZIP_DEFLATED, compresslevel=4) as archive:
        for name, digest in info["files"].items():
            path = (source / name).resolve()
            if not path.is_relative_to(source):
                raise ValueError("Invalid runtime path")
            data = path.read_bytes()
            verify_file(name, data, digest)
            archive.writestr(name, data)
        archive.writestr("runtime.json", manifest)
    staging.replace(target)
finally:
    staging.unlink(missing_ok=True)
print("Packaged", info["bundleId"], target.stat().st_size, "bytes")
