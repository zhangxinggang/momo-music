"""Compare existing desktop stems to Gerdes & Siedenburg 2023, Sec. 2.2."""
import csv
import shutil
import json
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy import signal

RATE = 24000
ROOT = Path("outputs/tide-live")
CAPTURE = Path(".build/pop-audit")


def a_weight(rate):
    # Analog A-weighting poles, bilinear transform, 1 kHz normalization.
    poles = -2*np.pi*np.array([20.598997,20.598997,107.65265,737.86223,12194.217,12194.217])
    sos = signal.zpk2sos(*signal.bilinear_zpk(np.zeros(4), poles, 1, fs=rate))
    sos[0,:3] /= abs(signal.sosfreqz(sos, worN=[1000], fs=rate)[1][0])
    return sos


def power(audio, rate):
    y = signal.sosfilt(a_weight(rate),audio,axis=0)
    blocks = len(y)//rate
    return np.mean(y[:blocks*rate].reshape(blocks,rate,-1)**2,axis=1)


def lar(voice, band):
    # Independent thresholds on the two stems. No incomplete or silent blocks.
    active = (voice > .01*voice.max(axis=0)) & (band > .01*band.max(axis=0))
    if not active.any():
        raise ValueError("No comparable active windows")
    return float(np.mean(10*np.log10(voice[active]/band[active])))


def stems(n, root=ROOT, capture=CAPTURE):
    directory = root/f"{n:02}"
    work = json.loads((directory/"studio.json").read_bytes())
    info = json.loads((capture/f"{n}.play.json").read_bytes())
    assert info["take"] == work["vocal"]["id"]
    band = np.fromfile(capture/f"{n}.f32",dtype="<f4").reshape(-1,2)
    raw, sr = sf.read(directory/(info["take"]+".wav"),always_2d=True,dtype="float32")
    assert len(band)==info["n"] and abs(len(raw)-len(band)) < RATE*.001 and sr==RATE
    raw *= .65 / max(.65, float(np.max(abs(raw))))
    voice = np.zeros_like(band)
    voice[:len(raw)] = raw[:len(band)]
    sections = work["sections"]
    last = [s for s in sections if s["role"]=="chorus"][-1]
    previous = 1
    points = [(0,1)]
    for s in sections:
        start = s["start"]*60/work["bpm"]
        level = 1.38 if s is last else {"chorus":1.18,"bridge":.92,"outro":.94}.get(s["role"],1)
        if start>0:
            points.append((max(0,start-.18),previous))
        points.append((start,level))
        previous = level
    points += [(len(band)/RATE-1.35,previous),(len(band)/RATE,0)]
    voice *= (.85*.82*np.interp(np.arange(len(voice))/RATE,*zip(*points)))[:,None]
    return work, voice, band


def shelf(hz, db, high=False):
    # S=1, the Web Audio shelf response. Time-varying section gains are common
    # to both buses. Applying the EQ after the gain here is an approximation.
    a = 10 ** (db/40)
    w = 2*np.pi*hz/RATE
    sign = -1 if high else 1
    c = sign*np.cos(w)
    b = np.sqrt(2*a)*np.sin(w)
    f = (a+1)-(a-1)*c
    g = (a+1)+(a-1)*c
    sos = np.array([a*(f+b),2*a*sign*((a-1)-(a+1)*c),a*(f-b),
                    g+b,-2*sign*((a-1)+(a+1)*c),g-b])
    return sos/sos[3]


def compare(n, output):
    w,voice,band = stems(n)
    vp = power(voice,RATE)
    old = lar(vp,power(band,RATE))
    eq = signal.sosfilt([shelf(170,-4),shelf(1500,2,True)],band,axis=0)
    bp = power(eq,RATE)
    # 2.7 dB is the published Pop mean. Leave an extra margin for solo lyrics,
    # limit the change and avoid drowning the vocal in low-frequency energy.
    diff = lar(vp,bp)
    rms = 10*np.log10(np.mean(voice**2)/np.mean(eq**2))
    trim = round(float(np.clip(min(9,diff-4.5,rms),0,9)),2)
    lift = min(5,.68*trim)
    w["vocal"]["bandTrimDb"] = trim
    w["mood"]["snapshot"]["interpretation"] = w["mood"]["snapshot"]["interpretation"].removesuffix(" · 重制版")+" · 流行混音"
    directory = output/f"{n:02}"
    directory.mkdir(exist_ok=True)
    original = ROOT/directory.name
    for name in [w["vocal"]["id"]+".wav","主旋律.musicxml","乐队.mid","歌词.txt","歌词.lrc","direction.json","segments.json"]:
        shutil.copyfile(original/name,directory/name)
    (directory/"studio.json").write_text(json.dumps(w,ensure_ascii=False,separators=(",",":")),encoding="utf8")
    values=[n,w["title"],round(old,2),trim,round(lift,2),round(lift-trim,2),round(diff-trim,2)]
    print(*values,flush=True)
    return values


def verify(output, capture):
    with (output/"人声平衡.csv").open(encoding="utf-8-sig") as f:
        heading,*rows = csv.reader(f)
    assert len(rows)==20
    measured=[]
    for row in rows:
        w,voice,band = stems(int(row[0]),output,capture)
        trim=w["vocal"]["bandTrimDb"]
        voice *= 10**((min(5,trim*.68)-trim)/20)
        result=lar(power(voice,RATE),power(band,RATE))
        print(w["title"],round(result,2),flush=True)
        assert abs(result-float(row[6])) < .3, w["title"]
        measured.append(row[:7]+[round(result,2)])
    with (output/"人声平衡.csv").open("w",newline="",encoding="utf-8-sig") as f:
        writer=csv.writer(f)
        writer.writerow(heading[:7]+["复测 LAR dB(A)"])
        writer.writerows(measured)


if __name__=="__main__":
    import sys
    output=Path("outputs/tide-pop")
    if "--verify" in sys.argv:
        verify(output,Path(".build/pop-measured"))
        raise SystemExit
    output.mkdir(exist_ok=True)
    if (output/"人声平衡.csv").exists():
        raise SystemExit("目标目录中已存在校准数据。")
    rows=[compare(i,output) for i in range(1,21)]
    with (output/"人声平衡.csv").open("w",newline="",encoding="utf-8-sig") as f:
        writer=csv.writer(f)
        writer.writerow(["编号","曲名","原混音 LAR dB(A)","相对校准 dB","伴奏增益 dB","主唱增益 dB","预计新混音 LAR dB(A)"])
        writer.writerows(rows)
    shutil.copyfile(ROOT/"响度核验.csv",output/"响度核验.csv")
