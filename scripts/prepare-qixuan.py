"""Prepare the optional Qixuan 2.7 singing backend for the current desktop product."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

ROOT=Path(__file__).resolve().parents[1]
bank_file="Qixuan_v2.7.0_DiffSinger_OpenUtau.zip"
vocoder_file="pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.oudep"
assets=[
    (bank_file,"https://github.com/yqzhishen/qixuan-diffsinger/releases/download/v2.7.0/","fe8ee7c95883d327a2b7facbbe832a7a53e1344918dc791ca83fc23b08034110"),
    (vocoder_file,"https://github.com/openvpi/vocoders/releases/download/pc-nsf-hifigan-44.1k-hop512-128bin-2025.02/","ba7d43142d41f6900c8264b5662ca7125a50feb8760bb8b9615c61a8f5e6902e")]
parser=argparse.ArgumentParser()
parser.add_argument("--cache",type=Path,default=ROOT/".build/qixuan-downloads")
args=parser.parse_args()
product=os.environ.get("MOMO_MUSIC_PRODUCT") or "momo-music"
config=json.loads((ROOT/"products"/product/"product.json").read_text(encoding="utf8"))
destination=Path(os.environ["LOCALAPPDATA"])/config["identifier"]/"singing/qixuan"
destination.mkdir(parents=True,exist_ok=True)
marker=destination/"ready.json"
manifest=dict(voice="Qixuan v2.7.0",archives=[a[2] for a in assets])
if marker.is_file():
    installed=json.loads(marker.read_text(encoding="utf8"))
    if (installed==manifest and (destination/"venv/Scripts/python.exe").is_file()
        and (destination/"models"/Path(bank_file).stem/"dsconfig.yaml").is_file()
        and (destination/"models"/(Path(vocoder_file).stem+".onnx")).is_file()):
        print(destination)
        sys.exit(0)
    marker.unlink()
args.cache.mkdir(parents=True,exist_ok=True)
for filename,url,expected in assets:
    archive=args.cache/filename
    if not archive.exists():
        with tempfile.NamedTemporaryFile(dir=args.cache,delete=False) as stream:
            temp=Path(stream.name)
        try:
            urllib.request.urlretrieve(url+filename,temp)
            with temp.open("rb") as stream:
                if hashlib.file_digest(stream,"sha256").hexdigest()!=expected:raise ValueError(filename+" 摘要不一致")
            os.replace(temp,archive)
        finally:
            temp.unlink(missing_ok=True)
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream,"sha256").hexdigest()!=expected:raise ValueError(filename+" 摘要不一致")
    with zipfile.ZipFile(archive) as bundle:
        bundle.extractall(destination/"models")
subprocess.run([sys.executable,"-m","venv",str(destination/"venv")],check=True)
python=destination/"venv/Scripts/python.exe"
subprocess.run([str(python),"-m","pip","install","onnxruntime>=1.19,<2","numpy>=1.26,<3","scipy>=1.12,<2","soundfile>=0.12,<1"],check=True)
with tempfile.NamedTemporaryFile(dir=destination,mode="w",encoding="utf8",delete=False) as temp:
    json.dump(manifest,temp)
os.replace(temp.name,marker)
print(destination)
