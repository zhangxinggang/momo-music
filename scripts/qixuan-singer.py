"""Local Mandarin singing backend for Momo Music (Qixuan v2.7 and DiffSinger)."""
import argparse
import json
import re
from pathlib import Path
import numpy as np
import onnxruntime as ort
import soundfile as sf

parser = argparse.ArgumentParser()
parser.add_argument("--bank", type=Path, required=True)
parser.add_argument("--vocoder", type=Path, required=True)
parser.add_argument("--score", type=Path, required=True)
parser.add_argument("--out", type=Path, required=True)
parser.add_argument("--duration-ms", type=int, required=True)
parser.add_argument("--pitch-shift", type=int, default=0)
parser.add_argument("--threads", type=int, default=2)
parser.add_argument("--steps", type=int, default=8)
parser.add_argument("--seed", type=int, default=2026)
args = parser.parse_args()
bank = args.bank
opt = ort.SessionOptions()
opt.intra_op_num_threads = max(1, args.threads or 2)
opt.inter_op_num_threads = 1
opt.enable_cpu_mem_arena = False
opt.add_session_config_entry("session.intra_op.allow_spinning","0")
ort.set_seed(args.seed)

def session(file):
    return ort.InferenceSession(str(file),opt,providers=["CPUExecutionProvider"])

def run(model, **kwargs):
    dtypes = {"tensor(int64)":np.int64, "tensor(float)":np.float32, "tensor(bool)":bool}
    inputs = {n.name:np.asarray(kwargs[n.name],dtype=dtypes[n.type]) for n in model.get_inputs()}
    return model.run(None,inputs)

def read_tokens(folder):
    return json.loads(next(folder.glob("*.phonemes.json")).read_text(encoding="utf-8-sig"))

# The dictionary also includes multi-language aliases. Index only single pinyin spellings.
raw = (bank/"dsdur/dsdict-zh.yaml").read_text(encoding="utf-8-sig")
dictionary = {m[1]: re.findall(r"^  - (\S+)",m[2],re.M) for m in
              re.finditer(r"^- grapheme: ([a-zv]+)\n  phonemes:\n((?:  - \S+\n)+)",raw,re.M)}
dictionary["SP"] = ["SP"]
del raw

linguistics = {}
inventories = {}
models = {}
for stage in ["dur","pitch","variance"]:
    directory = bank/("ds"+stage)
    inventories[stage]=read_tokens(directory)
    linguistics[stage]=session(next(directory.glob("*.linguistic.onnx")))
    models[stage]=session(next(directory.glob("*."+stage+".onnx")))
acoustic=session(next(bank.glob("*acoustic*.onnx")))
inventories["acoustic"]=read_tokens(bank)
vocoder=session(args.vocoder)
RATE,HOP=44100,512

def render_phrase(segment, is_chorus, style=None):
    durations=np.array(list(map(float,segment["duration"].split())))
    pitches=[p + args.pitch_shift if p else 0 for p in map(int,segment["note_pitch"].split())]
    syllables=[re.sub(r"[1-5]$","",s.removeprefix("zh_")).replace("u:","v") if s!="<SP>" else "SP"
               for s in segment["phoneme"].split()]
    # Extra context at segment edges allows the vocoder to finish releases before cropping.
    syllables=["SP",*syllables,"SP"]
    pitches=[0,*pitches,0]
    frames=np.diff(np.rint(np.cumsum([0,.12,*durations,.16])*RATE/HOP)).astype(int)
    types=[1,*map(int,segment["note_type"].split()),1]
    words=[dictionary[s][-1:] if kind==3 else dictionary[s] for s,kind in zip(syllables,types,strict=True)]
    phones=[p for word in words for p in word]
    divisions=[len(word) for word in words]
    languages=[[3 if p.startswith("zh/") else 0 for p in phones]]
    note_midi=np.asarray(pitches,dtype=np.float32)
    active=np.flatnonzero(note_midi)
    missing=np.flatnonzero(note_midi==0)
    note_midi[missing]=np.interp(missing,active,note_midi[active])
    def ids(stage):
        return [[inventories[stage][p] for p in phones]]
    encoded,mask=run(linguistics["dur"],tokens=ids("dur"),languages=languages,word_div=[divisions],word_dur=[frames])
    estimates=run(models["dur"],encoder_out=encoded,x_masks=mask,ph_midi=[np.repeat(np.rint(note_midi),divisions)])[0][0]
    allocated=[]
    offset=0
    for word,length in zip(words,frames):
        count = len(word)
        weights=np.maximum(.001,estimates[offset:offset+count])
        cuts=np.rint(np.cumsum(weights)*(length-count)/weights.sum()).astype(int)
        spans=1+np.diff(np.r_[0,cuts])
        # Stretch the rhyme on long notes. Scaling a stop closure to the
        # entire note creates a measurable hole before the vowel begins.
        if count > 1:
            initial = word[0].removeprefix("zh/")
            onset_limit = 7 if initial in {"b","p","d","t","g","k"} else 12
            excess = max(0, int(spans[0]) - onset_limit)
            spans[0] -= excess
            spans[-1] += excess
        allocated.extend(spans)
        offset+=count
    ph_dur=[allocated]
    n=frames.sum()
    def encoding(stage):
        return run(linguistics[stage],tokens=ids(stage),languages=languages,ph_dur=ph_dur)[0]
    pitch=run(models["pitch"],encoder_out=encoding("pitch"),ph_dur=ph_dur,note_midi=[note_midi],
              note_rest=[np.array(pitches)==0],note_dur=[frames],pitch=np.full((1,n),60),
              expr=np.full((1,n),.94 if is_chorus else .82),retake=np.ones((1,n)),steps=12)[0]
    init=np.zeros((1,n),np.float32)
    breath,voicing=run(models["variance"],encoder_out=encoding("variance"),ph_dur=ph_dur,pitch=pitch,
                       breathiness=init,voicing=init,retake=np.ones((1,n,2)),steps=8)
    gender,velocity=init,np.ones_like(init)
    if style:
        gender=np.full_like(init,style["gender"])
        velocity*=style["speed"]
        breath=breath+style["air"]-(.035 if is_chorus else 0)
        voicing=voicing+(.035 if is_chorus else -.015)
        # Vary the swell, release and pitch of held vowels together. A new
        # consonant and a continuation of the same vowel need different attacks.
        for j,(a,b) in enumerate(zip(np.cumsum([0,*frames]),np.cumsum(frames))):
            if b-a<28 or not pitches[j]:continue
            t=np.arange(b-a)*HOP/RATE
            u=t/((b-a)*HOP/RATE)
            tail=not pitches[j+1]
            swell=np.sin(np.pi*u)
            release=np.clip((u-.7)/.3,0,1)**2 if tail else 0
            voicing[:,a:b]+=.045*swell-.065*release
            breath[:,a:b]+=.052*release
            hz=style["hz"]+.09*(j%3)
            phase=2*np.pi*t*(hz+.16*u)
            depth=np.clip((t-.22)*3.5,0,1)*(1-.45*release)
            scoop=.21*np.exp(-t/.055) if types[j]==2 and pitches[j-1] and pitches[j]-pitches[j-1]>=3 else 0
            pitch[:,a:b]+=style["vib"]*depth*np.sin(phase)-scoop-.22*release
    f0=440*2**((pitch-69)/12)
    mel=run(acoustic,tokens=ids("acoustic"),languages=languages,durations=ph_dur,f0=f0,
            breathiness=breath,voicing=voicing,gender=gender,velocity=velocity,depth=.6,steps=args.steps)[0]
    wave=run(vocoder,mel=mel,f0=f0)[0].ravel()
    start=frames[0]*HOP
    return wave[start:start+round(durations.sum()*RATE)]

def render():
    segments = json.loads(args.score.read_text(encoding="utf8"))
    result = np.zeros(round(args.duration_ms*RATE/1000))
    texts = [s["text"].replace("<SP>", "").strip() for s in segments]
    for index, segment in enumerate(segments):
        start = round(segment["time"][0]*RATE/1000)
        # A returning chorus may answer the first one with different words.
        section = segment.get("section")
        chorus = section == "chorus" if section else texts.count(texts[index]) > 1
        style = None
        if section:
            style = dict(gender=-.36 if chorus else -.42, speed=1.04 if chorus else 1.0,
                         air=-.012 if chorus else .018, vib=.21 if chorus else .085,
                         hz=5.18 + .09 * (index % 4))
        samples = render_phrase(segment, chorus, style)
        count = min(len(result)-start,len(samples))
        fade = min(96,count//2)
        if fade:
            samples[:fade] *= np.linspace(0,1,fade)
            samples[count-fade:count] *= np.linspace(1,0,fade)
        result[start:start+count] += samples[:count]*(1.08 if chorus else .96)
        print("momo.phrase.complete",flush=True)
    result *= .87/max(.0001,np.max(abs(result)))
    sf.write(args.out,result,RATE,subtype="PCM_16")

if __name__ == "__main__":
    render()
