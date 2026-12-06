"""Encode the listening copy and measure all three deliverables with FFmpeg."""
from pathlib import Path
import json
import re
import subprocess
import sys
import wave

src,dest = map(Path,sys.argv[1:3])
ffmpeg=sys.argv[3] if len(sys.argv)>3 else "ffmpeg"
w=json.loads((src/"studio.json").read_bytes())
title=w["title"]
main=dest/(title+".wav")
mp3=dest/(title+".mp3")
tv=dest/"电视混音参考.wav"
for wav in (main,tv):
    with wave.open(str(wav)) as data:
        assert data.getnchannels()==2 and data.getframerate()==48000 and data.getsampwidth()==3
        assert data.getnframes()==round(48000*w["bars"]*240/w["bpm"])

def run(*args):
    return subprocess.run([ffmpeg,"-nostdin","-hide_banner",*map(str,args)],
        check=True,stderr=subprocess.PIPE,encoding="utf8",errors="replace").stderr

run("-loglevel","error","-y","-i",main,"-codec:a","libmp3lame","-b:a","256k",
    "-metadata","title="+title,"-metadata","artist=Momo Music · "+w["vocal"]["voiceName"],mp3)

def measure(audio):
    text=run("-i",audio,"-af","ebur128=peak=true","-f","null","-").split("Summary:")[-1]
    def value(name):
        return float(re.search(r"\b"+name+r":\s+(-?[0-9.]+)",text).group(1))
    return dict(LUFS=value("I"),LRA=value("LRA"),dBTP=value("Peak"))

report={"master":measure(main),"mp3":measure(mp3),"tv":measure(tv)}
print(json.dumps(report,indent=2))
assert -26 <= report["tv"]["LUFS"] <= -22 and report["tv"]["dBTP"] <= -2
assert all(v["dBTP"]<=-1 for v in report.values())
assert abs(report["master"]["LUFS"]-report["mp3"]["LUFS"])<.5
(src/"delivery.json").write_text(json.dumps(report,indent=2))
