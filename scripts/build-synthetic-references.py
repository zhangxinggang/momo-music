"""Build two original parametric vowel references without recordings or voice clones."""
import array, json, math, wave
from pathlib import Path
out = Path(__file__).resolve().parents[1] / "apps/desktop/src-tauri/assets/singing"
for name, transpose, resonances in [("velvet", -5, (520, 1050, 2400)), ("glass", 3, (810, 1510, 3200))]:
    samples, f0 = array.array("h"), []
    notes = [60, 64, 62, 65, 64, 60]
    phase = 0
    for p, duration in zip(notes, [.64,.48,.80,.64,.48,.96]):
        freq = 440 * 2**((p+transpose-69)/12)
        harmonics = [(h, (.12/h + sum(a*math.exp(-((h*freq-f)/b)**2) for f,b,a in zip(resonances,[115,160,205],[1,.58,.21])))/h**.55) for h in range(1,34)]
        for i in range(round(duration*24000)):
            t = i/24000
            hz = freq*(1+.008*math.sin(2*math.pi*5.2*t)*min(1,t*4))
            phase += 2*math.pi*hz/24000
            if i%480==0: f0.append(f"{hz:.1f}")
            amp = max(0,min(1,t/.055,(duration-t)/.065))
            samples.append(round(15000*amp*sum(a*math.sin(h*phase) for h,a in harmonics)/sum(a for _,a in harmonics)))
    with wave.open(str(out/(name+".wav")), "wb") as w:
        w.setparams((1,2,24000,0,"NONE","")); w.writeframes(samples.tobytes())
    meta = dict(index=name,language="Mandarin",time=[0,4000],text="啊 啊 啊 啊 啊 啊",phoneme=" ".join(["zh_a1"]*6),duration=".64 .48 .80 .64 .48 .96",note_pitch=" ".join(str(p+transpose) for p in notes), note_type="2 2 2 2 2 2",f0=" ".join(f0))
    (out/(name+".json")).write_text(json.dumps([meta],ensure_ascii=False),encoding="utf8")
