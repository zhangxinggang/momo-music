"""Prepare aligned playback and in-ear click tracks with eight beats of pre-roll."""
import array
import json
import math
import re
from pathlib import Path
import sys
import wave

source,dest=map(Path,sys.argv[1:3])
work=json.loads((source/"studio.json").read_bytes())
folder=dest/"排练"
folder.mkdir(exist_ok=True)
with wave.open(str(dest/"伴奏.wav"),"rb") as band:
    rate=band.getframerate()
    def frame(beat):
        return round(rate*beat*60/work["bpm"])
    pre=frame(8)
    total=band.getnframes()+pre
    with wave.open(str(folder/"伴奏含两小节静音.wav"),"wb") as track:
        track.setparams(band.getparams())
        track.writeframesraw(bytes(pre*band.getnchannels()*band.getsampwidth()))
        while block:=band.readframes(rate):
            track.writeframesraw(block)

with wave.open(str(dest/"低声部和声.wav"),"rb") as harmony, wave.open(str(folder/"可选和声.wav"),"wb") as take:
    assert harmony.getnframes()+pre==total and harmony.getframerate()==rate
    take.setparams(harmony.getparams())
    take.writeframesraw(bytes(pre*harmony.getnchannels()*harmony.getsampwidth()))
    while block:=harmony.readframes(rate):
        take.writeframesraw(block)

with wave.open(str(folder/"耳返节拍.wav"),"wb") as click:
    click.setparams((1,2,rate,total,"NONE","not compressed"))
    for i in range(8+work["bars"]*4):
        hz=1350 if i%4==0 else 900
        gain=6200 if i%4==0 else 3700
        n=min(total,frame(i+1))-frame(i)
        data=array.array("h",[0])*n
        for j in range(round(rate*.06)):
            t=j/rate
            data[j]=round(gain*math.sin(2*math.pi*hz*t)*min(1,t*1200)*math.exp(-86*t))
        click.writeframesraw(data.tobytes())
    assert click.getnframes()==total

def offset(m):
    stamp=int(m[1])*60000+int(m[2])*1000+int(m[3])+round(pre*1000/rate)
    minute,rest=divmod(stamp,60000)
    return f"[{minute:02}:{rest//1000:02}.{rest%1000:03}]"

lyrics=(dest/(work["title"]+".lrc")).read_text(encoding="utf8")
adjusted=re.sub(r"\[(\d+):(\d+)\.(\d{3})\]",offset,lyrics)
(folder/"伴奏含两小节静音.lrc").write_text(adjusted,encoding="utf8")
(folder/"走台说明.txt").write_text(
    f"《{work['title']}》  D 大调  4/4  {work['bpm']} BPM\n"
    "伴奏、耳返节拍、可选和声从同一位置开始播放，关闭自动淡入和自动变速。\n"
    "如有现场和声歌手，可将可选和声静音。和声只在后两段副歌进入。\n"
    "伴奏送前场和耳返。节拍仅送耳返，先用低音量试音。\n"
    f"预备两小节共 8 拍，约 {pre/rate:.3f} 秒。第 9 拍主唱唱出歌名。\n"
    "手掌回应在歌名之后，乐队保持休止。排练目录的歌词时间已后移两小节。\n"
    "正式版、人声与伴奏分轨均无预备拍。\n",encoding="utf-8-sig")
print("Rehearsal",total,"frames, count-in",pre)
