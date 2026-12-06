"""Re-record changed phrases through the app and splice at the original phrase boundaries."""
import hashlib
import json
import os
import subprocess
import sys
import wave
from pathlib import Path

old,new,program=map(Path,sys.argv[1:4])
def read(d,key):
    return json.loads((d/(key+".json")).read_bytes())
def write(key,data):
    (new/(key+".json")).write_text(json.dumps(data,ensure_ascii=False),encoding="utf8")
def take_dir(job):
    return Path(os.environ["LOCALAPPDATA"])/"studio.momo.music"/"singing"/"takes"/job["workId"]
def pcm(path):
    with wave.open(str(path),"rb") as wav:
        assert wav.getsampwidth()==2 and wav.getnchannels()==1
        return wav.getframerate(),wav.readframes(wav.getnframes())
def retake(track):
    prior=read(old,track)
    job=read(new,track)
    if job["options"]!=prior["options"] or job["durationMs"]!=prior["durationMs"]:
        raise ValueError("Voice options or duration changed. Render the full take.")
    prev=prior["segments"]
    next_lines=job["segments"]
    if [s["time"] for s in prev]!=[s["time"] for s in next_lines]:
        raise ValueError("Phrase boundaries changed. Render the full take.")
    changed=[s for s,p in zip(next_lines,prev) if s!=p]
    if not changed:
        raise ValueError("No changed phrases for "+track)
    name=track+"-retake"
    write(name,dict(job,segments=changed))
    subprocess.run([program,new/(name+".json"),new/(name+"-result.json")],check=True)
    result=read(new,name+"-result")
    old_id=read(old,track+"-result")["id"]
    rate,base=pcm(take_dir(prior)/(old_id+".wav"))
    sr,replacement=pcm(take_dir(job)/(result["id"]+".wav"))
    assert sr==rate and len(base)==len(replacement)
    audio=bytearray(base)
    for seg in changed:
        a,b=[2*((v*rate+500)//1000) for v in seg["time"]]
        if not any(replacement[a:b]):
            raise ValueError("Silent replacement for "+seg["index"])
        audio[a:b]=replacement[a:b]
    key=hashlib.sha256(audio).hexdigest()[:16]
    dest=take_dir(job)/(key+".wav")
    if not dest.exists():
        with wave.open(str(dest),"wb") as wav:
            wav.setparams((1,2,rate,0,"NONE","not compressed"))
            wav.writeframes(audio)
    assert pcm(dest)==(rate,audio)
    write(track+"-result",dict(result,id=key))
    print(track,len(changed),"changed,",len(prev)-len(changed),"preserved",key,flush=True)
for key in sys.argv[4:]:
    retake(key)
