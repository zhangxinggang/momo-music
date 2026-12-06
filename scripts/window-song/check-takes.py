"""Compare voice takes against the same score and lyric windows. A triage aid for listening."""
import json
import math
import os
from pathlib import Path
import re
import sys

import numpy as np
import parselmouth
from scipy.signal import resample_poly
import sherpa_onnx
import soundfile as sf

src=Path(sys.argv[1])
base=Path(os.environ["LOCALAPPDATA"])/"studio.momo.music"/"singing"
w=json.loads((src/"arranged.json").read_bytes())
beat=60/w["bpm"]
notes={n["id"]:n for n in w["notes"]}
lines=[]
line=[]
for i,word in enumerate(w["words"]):
    line.extend((word["text"].strip(),notes[k]) for k in word["notes"])
    if i+1==len(w["words"]) or "\n" in word["text"]:
        lines.append(line)
        line=[]
lyrics=w["mood"]["lyricDraft"].replace("\n\n","\n").splitlines()
assert len(lines)==len(lyrics)
models=base/"analysis"
rec=sherpa_onnx.OfflineRecognizer.from_sense_voice(model=str(models/"model.int8.onnx"),
    tokens=str(models/"tokens.txt"),language="zh",num_threads=2,use_itn=False)
def chinese(words):
    return "".join(re.findall(r"[\u3400-\u9fff]",words))
def edits(a,b):
    d=list(range(len(b)+1))
    for i,x in enumerate(a):
        row=[i+1]
        for j,y in enumerate(b):
            row.append(min(d[j+1]+1,d[j]+(x!=y),row[-1]+1))
        d=row
    return d[-1]
for take in sys.argv[2:]:
    full=Path(take)
    if not full.is_file():
        data=json.loads((src/(take+"-result.json")).read_bytes())
        full=base/"takes"/w["id"]/(data["id"]+".wav")
    x,rate=sf.read(full,always_2d=True,dtype="float32")
    g=math.gcd(16000,rate)
    x=resample_poly(x.mean(axis=1),16000//g,rate//g)
    pitch=parselmouth.Sound(x,sampling_frequency=16000).to_pitch(time_step=.01,pitch_floor=165,pitch_ceiling=850)
    times=pitch.xs()
    hz=pitch.selected_array["frequency"]
    report=[]
    for i,phrase in enumerate(lines):
        first=phrase[0][1]["beat"]*beat
        last=phrase[-1][1]
        end=(last["beat"]+last["length"])*beat
        samples=x[max(0,round((first-.12)*16000)):round((end+.14)*16000)]
        stream=rec.create_stream()
        stream.accept_waveform(16000,samples)
        rec.decode_stream(stream)
        heard=chinese(stream.result.text)
        deviations=[]
        for ch,n in phrase:
            lo=n["beat"]*beat
            dur=n["length"]*beat
            part=hz[(times>lo+dur*.34)&(times<lo+dur*.86)&(hz>0)]
            if len(part)<3:
                deviations.append([ch,None])
            else:
                cents=1200*math.log2(np.median(part)/440)+100*(69-n["pitch"])
                deviations.append([ch,round(cents)])
        report.append(dict(index=i,at=round(first,3),text=lyrics[i],recognized=heard,
            edits=edits(chinese(lyrics[i]),heard),cents=deviations))
    (src/(Path(take).stem+"-pitch.json")).write_text(json.dumps(report,ensure_ascii=False,indent=1),encoding="utf8")
    diff=[abs(c) for row in report for _,c in row["cents"] if c!=None]
    print(take,"notes",len(diff),"median pitch deviation in cents",np.median(diff),
          "ASR edits",sum(row["edits"] for row in report),"characters",sum(len(chinese(x)) for x in lyrics))
