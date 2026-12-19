"""Select a verified render; keep both native takes and their measurements."""
import json
from pathlib import Path
from shutil import copyfile
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[2]
ALBUM=ROOT/"outputs/2026-12-12"
FILES=["work.json","singer.json","歌词.txt","vocal.musicxml","vocal.mid","vocal.wav","generation.json","audit.json"]
def read(p):return json.loads(p.read_text(encoding="utf8"))

def select(id):
    folder=ALBUM/id
    first=folder/"initial"
    second=folder/"review"
    if not first.is_dir():
        first.mkdir()
        for name in FILES:copyfile(folder/name,first/name)
    results=[read(p/"audit.json") for p in [first,second]]
    def rank(result):
        flags=dict(result["checks"])
        error=result["asr"]["syllable_error_rate"]
        flags["syllable_recognition"]=error<=.4
        return (sum(not v for v in flags.values()),error,-result["stats"]["within_one_semitone"])
    winner=min(range(2),key=lambda i:rank(results[i]))
    if read(second/"generation.json").get("lyricEdit") and rank(results[1])[0]==0:
        winner=1
    chosen=(first,second)[winner]
    for name in FILES:copyfile(chosen/name,folder/name)
    outcome={"initial":"initial/vocal.wav","revision":"review/vocal.wav","selection":["initial","review"][winner],
             "initial_syllable_error":results[0]["asr"]["syllable_error_rate"],
             "revision_syllable_error":results[1]["asr"]["syllable_error_rate"],
             "all_pass":rank(results[winner])[0]==0}
    (folder/"comparison.json").write_text(json.dumps(outcome,indent=2),encoding="utf8")
    subprocess.run([sys.executable,str(Path(__file__).with_name("mix.py")),id],check=True)
    subprocess.run(["node","--experimental-strip-types","scripts/december-songs/native.mjs","save",id],cwd=ROOT,check=True)
    print(id,outcome,flush=True)

for id in sys.argv[1:]:
    select(id)
