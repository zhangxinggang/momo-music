"""Install the optional local Mandarin transcription and pitch analysis worker."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
ASR = "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/"
parser = argparse.ArgumentParser()
parser.add_argument("--separate", action="store_true", help="Include the optional MDX vocal separator")
args = parser.parse_args()
product = os.environ.get("MOMO_MUSIC_PRODUCT") or "momo-music"
identifier = json.loads((ROOT / "products" / product / "product.json").read_text(encoding="utf8"))["identifier"]
dest = Path(os.environ["LOCALAPPDATA"]) / identifier / "singing/analysis"
dest.mkdir(parents=True, exist_ok=True)


def install(name, url, digest, cached):
    target = dest / name
    def verified(file):
        with file.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest() == digest
    if target.exists() and verified(target):
        return
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        staged = Path(tmp) / name
        source = ROOT / ".build" / cached
        if source.is_file() and verified(source):
            shutil.copyfile(source, staged)
        else:
            urllib.request.urlretrieve(url, staged)
        if not verified(staged):
            raise ValueError("Unexpected model file " + name)
        os.replace(staged, target)


install("model.int8.onnx", ASR + "model.int8.onnx", "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51", "album-asr/model.int8.onnx")
install("tokens.txt", ASR + "tokens.txt", "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc", "album-asr/tokens.txt")
if args.separate:
    install("mdx-vocal.onnx", "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx",
            "534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111", "mdx-vocal.onnx")
python = dest / "venv/Scripts/python.exe"
if not python.exists():
    subprocess.run([sys.executable, "-m", "venv", str(dest / "venv")], check=True)
subprocess.run([str(python), "-m", "pip", "install", "numpy>=1.26,<3", "scipy>=1.12,<2", "sherpa-onnx>=1.12,<3",
                "praat-parselmouth>=0.4.5,<0.5", "soundfile>=0.12,<1", "onnxruntime>=1.19,<2"], check=True)
subprocess.run([str(python), "-I", "-c", "import numpy, scipy, sherpa_onnx, parselmouth, soundfile, onnxruntime"], check=True)
(dest / "ready").write_text("1")
print(dest)
