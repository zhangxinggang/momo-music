"""Mix the scored vocal with sampled instruments supplied by Momo Music."""
from functools import lru_cache
from pathlib import Path
import json
import sys
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt
from scipy.ndimage import gaussian_filter1d

ROOT = Path(__file__).resolve().parents[2]
RATE = 24000
TRIADS = [(48,52,55),(45,48,52),(53,57,60),(43,47,50),(50,53,57),(52,55,59)]

@lru_cache(maxsize=144)
def sample(instrument, pitch):
    candidates = []
    for file in (ROOT/"static/samples/gm"/instrument).glob("*.mp3"):
        key = file.stem
        midi = 12*(int(key[-1])+1) + {"C":0,"F":5}[key[0]]
        candidates.append((abs(midi-pitch),midi,file))
    _, base, filename = min(candidates)
    data, sr = sf.read(filename,dtype="float32",always_2d=True)
    data = data.mean(axis=1)
    positions = np.arange(0,len(data)-1,2**((pitch-base)/12)*sr/RATE)
    result = np.interp(positions,np.arange(len(data)),data)
    return result / max(.005,np.max(abs(result)))

def place(mix, signal, at, pan):
    start = round(at*RATE)
    length = min(len(signal),len(mix)-start)
    if length>0:
        mix[start:start+length] += signal[:length,None] * np.sqrt([1-pan,pan])

def note(mix, inst, pitch, at, dur, level, pan):
    raw = sample(inst,pitch)
    count = min(len(raw),round(dur*RATE))
    env = np.ones(count)
    tail = min(round(RATE*.18),count//2)
    if tail: env[-tail:] *= np.linspace(1,0,tail)**2
    place(mix,raw[:count]*env*level,at,pan)

def harmony(notes, bars):
    # Choose diatonic harmony against sustained melody notes, limiting repeated
    # chords and favouring conventional root motion and phrase resolutions.
    states = {None:(0,[])}
    for bar in range(bars):
        local = [(n["pitch"]%12,max(0,min(n["beat"]+n["length"],4*bar+4)-max(n["beat"],4*bar))) for n in notes
                 if n["beat"]<4*bar+4 and n["beat"]+n["length"]>4*bar]
        choices = {}
        for j, triad in enumerate(TRIADS):
            pcs = [p%12 for p in triad]
            fit = sum(d*(1 if p in pcs else -.25) for p,d in local)
            cadence = (1.5 if bar==bars-1 and j==0 else 0)
            choices[j] = max((cost+fit+cadence+(.4 if prev in (1,2,4) and j==3 else 0)
                              +(.6 if prev==3 and j in (0,1) else 0)-(.95 if j==prev else 0), path+[j])
                             for prev,(cost,path) in states.items())
        states = choices
    return max(states.values())[1]

def mix_song(folder):
    work = json.loads((folder/"work.json").read_text(encoding="utf8"))
    voice, rate = sf.read(folder/"vocal.wav")
    if rate!=RATE:
        from scipy.signal import resample_poly
        import math
        divisor=math.gcd(rate,RATE)
        voice=resample_poly(voice,RATE//divisor,rate//divisor)
    voice = sosfilt(butter(2,65,fs=RATE,btype="highpass",output="sos"),voice)
    active = np.percentile(abs(voice),90)
    voice *= .15 / max(active,.001)
    # Gentle parallel saturation and short room reflections keep words up front.
    voice = .75*voice + .25*np.tanh(2*voice)/2
    backing = np.zeros((len(voice),2))
    spb = 60/work["bpm"]
    bars = round(work["bars"])
    chords = harmony(work["notes"],bars)
    style=work["mood"]["style"]
    timbre=["acoustic_grand_piano","acoustic_guitar_nylon","electric_piano_1"][(int(folder.name)-1)%3]
    rng=np.random.default_rng(701+int(folder.name))
    t=np.arange(round(.24*RATE))/RATE
    kick=np.sin(2*np.pi*(48*t+2.1*(1-np.exp(-t*38))))*np.exp(-t*23)
    noise=rng.standard_normal(len(t))
    snare=sosfilt(butter(2,1300,fs=RATE,btype="highpass",output="sos"),noise)*np.exp(-t*32)
    hat=sosfilt(butter(2,6500,fs=RATE,btype="highpass",output="sos"),noise)*np.exp(-t*76)
    for bar,index in enumerate(chords):
        triad=TRIADS[index]
        chorus=any(s["role"]=="chorus" and s["start"]<=bar*4<s["end"] for s in work["sections"])
        origin=4*bar*spb
        pattern=([(0,0),(1,2),(2,1),(3,2)] if style=="ballad" else [(0,0),(.75,1),(1.5,2),(2.5,0),(3.5,2)])
        for offset,degree in pattern:
            note(backing,timbre,triad[degree]+12,origin+offset*spb,1.6*spb,.060 if chorus else .045,.32+degree*.15)
        if chorus:
            for j,pitch in enumerate(triad):
                note(backing,"electric_piano_2",pitch+12,origin+j*.015,3.8*spb,.026,.7)
        for offset in (0,2):
            note(backing,"acoustic_bass",triad[0]-(12 if triad[0]>47 else 0),origin+offset*spb,1.6*spb,.075,.49)
            place(backing,kick*(.055 if chorus else .03),origin+offset*spb,.5)
        for offset in ([2] if style=="ballad" else [1,3]):
            place(backing,snare*(.012 if chorus else .006),origin+offset*spb+.008,.56)
        if chorus or style=="dance":
            for offset in np.arange(.5,4,1):
                place(backing,hat*.019,origin+offset*spb,.68)
    mix=backing
    place(mix,voice,0,.5)
    for delay,level,pan in [(.036,.075,.22),(.059,.062,.78),(.089,.04,.35),(.14,.03,.64)]:
        place(mix,voice*level,delay,pan)
    fade=min(RATE//7,len(mix));mix[-fade:]*=np.linspace(1,0,fade)[:,None]
    mix*=.89/max(.001,np.max(np.abs(mix)))
    sf.write(folder/"song.wav",mix,RATE,subtype="PCM_16")
    print(folder.name,flush=True)

if __name__=="__main__":
    for folder in sorted((ROOT/"outputs/2026-12-12").glob("[0-9][0-9]")):
        if (folder/"vocal.wav").exists() and (not sys.argv[1:] or folder.name in sys.argv[1:]):
            mix_song(folder)
