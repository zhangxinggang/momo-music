"""Mix SoulX lead and Qixuan support at the band's 48 kHz sample rate."""
from pathlib import Path
import hashlib
import json
import os
import math
import sys
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt, oaconvolve, resample_poly
from scipy.ndimage import gaussian_filter1d, maximum_filter1d
import pyloudnorm as pyln
from layers import overdubs

source, dest = map(Path, sys.argv[1:3])
dest.mkdir(parents=True,exist_ok=True)
w = json.loads((source/'arranged.json').read_bytes())
sr=48000
hop=sr//50
length=round(w['bars']*240/w['bpm']*sr)
seconds=length/sr
meter=pyln.Meter(sr)
level=meter.integrated_loudness
rng=np.random.default_rng(435)
def db(x):
    return 20*np.log10(np.maximum(x,1e-8))
def amp(d):
    return 10**(d/20)
def band(x,lo,hi):
    return sosfilt(butter(2,[lo,hi],fs=sr,btype="bandpass",output="sos"),x,axis=0).astype('f')
def env(x):
    m=x[:len(x)//hop*hop].reshape(len(x)//hop,hop,-1)
    return np.sqrt(np.mean(m*m,axis=(1,2))+1e-12)
def smooth(values,sigma):
    return np.interp(np.arange(length),np.arange(len(values))*hop+hop//2,gaussian_filter1d(values,sigma)).astype('f')
def load(job):
    result=json.loads((source/(job+"-result.json")).read_bytes())
    take=Path(os.environ["LOCALAPPDATA"])/"studio.momo.music"/"singing"/"takes"/w["id"]/(result["id"]+".wav")
    x,rate=sf.read(take,dtype='float32',always_2d=True)
    print(job,result["id"],rate,x.shape,flush=True)
    assert abs(len(x)*sr/rate-length)<48
    divisor=math.gcd(sr,rate)
    x=resample_poly(x.mean(axis=1),sr//divisor,rate//divisor)
    return np.pad(x[:length],(0,max(0,length-len(x))))
def delay(x,d):
    frames=round(d*sr)
    return np.pad(x[:-frames],(frames,0))
def vocal(x):
    x=band(x,82,14900)
    x=x-.13*band(x,250,480)+.16*band(x,1400,3400)
    # Slow gain riding keeps soft syllables intelligible. Limit boost in rests.
    e=db(env(x))
    mid=np.percentile(e[e>-45],60)
    x*=amp(smooth(np.clip((mid-e)*.54,-6,5),4))
    hiss=band(x,5450,10000)
    x-=hiss*smooth(np.clip((db(env(hiss))+33)/20,0,.46),1)
    return x*amp(-19-level(x))
guide="--guide" in sys.argv
support=vocal(load("qixuan"))
if guide:
    lead=support.copy()
else:
    raw=load("sing")
    # The third held 下 has an audible subharmonic. Comp just its tail from
    # the matching second refrain, fading across the unvoiced consonant.
    cues=json.loads((source/"sing.json").read_bytes())["segments"]
    hooks=[s for s in cues if s["text"].replace("<SP>","").split()==list("听见就拍两下下")]
    assert len(hooks)==3 and hooks[1]["note_pitch"]==hooks[2]["note_pitch"]
    def tail(seg):
        begin,end=seg["time"]
        return raw[round((begin+2270)*sr/1000):round(end*sr/1000)]
    before,after=map(tail,hooks[1:])
    assert len(before)==len(after)
    f=np.minimum(1,np.arange(len(after))/(.035*sr))
    after[:]=(1-f)*after+f*before
    sf.write(source/"comp.wav",raw,sr,subtype="PCM_24")
    lead=vocal(raw)
harm=vocal(load("sing-back"))
harm[round(256*60*sr/w["bpm"]):]*=1.29
effect=np.full(length,.105,dtype='f')
double=np.zeros(length,dtype='f')
for sec in w["sections"]:
    if sec["role"]=="chorus":
        a,b=[round(sec[k]*60*sr/w["bpm"]) for k in ("start","end")]
        effect[a:b]=.18
        if not guide:
            double[a:b]=.24 if sec["start"]>=256 else .16 if sec["start"]>=176 else .09
            # Let the lead carry the first consonants by itself.
            for offset in (0,32):
                first=a+round(offset*60*sr/w["bpm"])
                size=round(2.8*60*sr/w["bpm"])
                double[first:first+size]*=np.linspace(.12,1,size)
            for offset,boost in [(16,1.6 if sec["start"]==64 else 1.2),(24,.85)]:
                lo=a+round(offset*60*sr/w["bpm"])
                hi=a+round((offset+8)*60*sr/w["bpm"])
                edge=round(.14*sr)
                ramp=np.ones(hi-lo,dtype="f")
                ramp[:edge]=np.linspace(0,1,edge)
                ramp[-edge:]=np.linspace(1,0,edge)
                lead[lo:hi]*=amp(ramp*boost)
wet=band(lead+.27*harm,280,6400)
voices=[]
background=[]
for left in (True,False):
    t=np.arange(sr*2)/sr
    room=rng.standard_normal(len(t))*np.exp(-4.7*t)*(t>.036)
    room=band(room,330,7200)
    room/=np.linalg.norm(room)
    reverb=oaconvolve(wet,room)[:length].copy()
    reverb*=np.std(wet)/np.std(reverb)
    echo=delay(wet,(.75 if left else 1)*60/w["bpm"])
    side=delay(harm,.013 if left else .029)
    unison=delay(support,.009 if left else .021)
    backing=.29*side+.14*harm
    background.append(backing)
    voices.append(lead+double*unison+backing+effect*(reverb+.38*echo+.45*delay(wet,.025 if left else .017)))
voice=np.stack(voices,axis=1)
background=np.stack(background,axis=1)
del voices,harm,wet,reverb,side,echo,support,unison,double
music=np.fromfile(source/'band.f32',dtype='<f4').reshape(-1,2)
assert len(music)==length
raw_level=level(music)
if "--palms" in sys.argv:
    # Original dry Foley from Sound. Cut five different gestures at their
    # transients instead of pitching one burst of synthetic noise repeatedly.
    sample,rate=sf.read(Path(__file__).with_name("palms.wav"),dtype="float32")
    assert rate==sr and sample.shape[1]==2
    sample=band(sample,380,9400)
    shots=[]
    for t in [.8969,1.5396,2.2162,2.8801,3.5537]:
        onset=round(t*sr)
        transient=sample[onset-480:onset+11040].copy()
        transient[-2400:]*=np.linspace(1,0,2400)[:,None]
        shots.append(transient/np.std(transient))
    gestures=np.random.default_rng(106)
    for j,e in enumerate(w["arrangement"]["events"]):
        if e["part"]!="drums" or e["pitch"]!=39 or e["velocity"]<.7: continue
        b=e["beat"]
        at=round(b*60*sr/w["bpm"])
        music[at:at+11040]*=.21
        count=1 if b<64 or 159<=b<160 else 2 if b<176 or b>=319 else 4 if b<256 else 7
        for i in range(count):
            shot=shots[(j+2*i)%len(shots)]
            start=at-480+(round(gestures.uniform(-.014,.026)*sr) if i else 0)
            pan=gestures.uniform(-.78,.78) if i else .06
            scale=.0067*e["velocity"]/np.sqrt(count)
            music[start:start+len(shot)]+=scale*shot*np.sqrt([1-pan,1+pan])
# Use the close clap as the centre of a response, then widen the answering
# hands. The early, single-window answers should sound closer than the crowd.
for e in w["arrangement"]["events"]:
    if "--palms" in sys.argv: break
    if e["part"]!="drums" or e["pitch"]!=39 or e["velocity"]<.7: continue
    start=round(e["beat"]*60*sr/w["bpm"])
    dur=round(.235*sr)
    if e["beat"]>=319:
        # Recover the pair after the player has faded the ending. Use the
        # unmasked opening hits, at the printed coda's eighth-note spacing.
        src=round((6 if e["beat"]==319 else 7)*60*sr/w["bpm"])
        music[start:start+dur]=music[src:src+dur]*1.24
    palm=music[start:start+dur].mean(axis=1)
    music[start:start+dur]*=.59
    crowd=1 if e["beat"]<64 or 159<=e["beat"]<160 else 4 if e["beat"]<256 else 7
    for i in range(crowd):
        pos=rng.uniform(-.92,.92)
        shift=round(sr*rng.uniform(-.013,.035))
        speed=rng.uniform(.77,1.16)
        x=np.interp(np.arange(dur)*speed,np.arange(dur),palm,right=0)
        music[start+shift:start+shift+dur]+=x[:,None]*np.sqrt([1-pos,1+pos])*.4/np.sqrt(crowd)
for c in [0,1]:
    # Short early reflections keep the claps in the same room as the singer.
    t=np.arange(sr//2)/sr
    impulse=band(rng.standard_normal(len(t))*np.exp(-9*t)*(t>.022),390,7900)
    reflected=oaconvolve(music[:,c],impulse)[:length]
    music[:,c]+=.16*np.std(music[:,c])*reflected/np.std(reflected)
del reflected
music+=overdubs(w,sr,length)
# Widen chord and keyboard tails without decorrelating the centered rhythm track.
width=band(music[:,0]-music[:,1],320,7600)*.29
music+=np.stack([width,-width],axis=1)
music=music+.065*band(music,85,145)+.09*band(music,3800,9400)
presence=band(music,1100,4200)
active=np.clip((db(env(lead))+46)/21,0,1)
music-=.22*presence*smooth(active,3)[:,None]
del presence,width
music*=amp(-17.9-level(music))
music*=amp(smooth(1.6-2.7*active,6))[:,None]
for bus in (voice,music,background):
    start,end=[round(b*60*sr/w["bpm"]) for b in (256,304)]
    bus[start-sr:start]*=np.linspace(1,amp(.8),sr)[:,None]
    bus[start:end]*=amp(.8)
    bus[end:end+sr]*=np.linspace(amp(.8),1,sr)[:,None]
    bus[-(sr//7):]*=np.linspace(1,0,sr//7)[:,None]
mix=music+voice
raw_lufs=level(mix)
gain=amp(-14.5-raw_lufs)
# Inspect intersample peaks at 4x in bounded chunks. A shared gain envelope
# leaves stereo positions intact and lets the two printed stems sum to the master.
step=sr//1000
def peaks(x):
    pad=(-len(x))%step
    return np.pad(abs(x),((0,pad),(0,0))).reshape(-1,step*2).max(axis=1)
peak=np.maximum(peaks(music),peaks(voice))
for a in range(0,length,sr):
    b=min(a+sr,length)
    first=max(0,a-32)
    high=resample_poly(mix[first:b+32],4,1,axis=0)
    high=high[(a-first)*4:(b-first)*4]
    n=(-len(high))%(step*4)
    p=np.pad(abs(high),((0,n),(0,0))).reshape(-1,step*8).max(axis=1)
    peak[a//step:a//step+len(p)]=np.maximum(peak[a//step:a//step+len(p)],p)
def limiter(gain,ceiling):
    reduction=np.maximum(0,db(peak*gain)-ceiling)
    envelope=gaussian_filter1d(maximum_filter1d(reduction,23),3)
    return gain*amp(-np.interp(np.arange(length),np.arange(len(peak))*step+step//2,envelope).astype('f'))
def save(name,data):
    assert np.isfinite(data).all() and abs(data).max()<1
    sf.write(dest/(name+'.wav'),data,sr,subtype='PCM_24')
tv_gain=amp(-24-raw_lufs)
tv=mix*limiter(tv_gain,-3)[:,None]
save("电视混音参考",tv)
tv_lufs=level(tv)
correlation=np.corrcoef(tv.T)[0,1]
del tv
over=peak*gain>amp(-1.65)
trim=limiter(gain,-1.65)
mix*=trim[:,None]
save(w['title'],mix)
save('伴奏',music*trim[:,None])
save('人声',voice*trim[:,None])
save('低声部和声',background*trim[:,None])
# Derive the library take at the same band level used by desktop playback.
ratio=amp(raw_level-level(music))
take=voice*ratio/.85
take*=min(1,.64/np.max(abs(take)))
take_id=hashlib.sha256(take.tobytes()).hexdigest()[:16]
sf.write(source/(take_id+'.wav'),take,sr,subtype='PCM_16')
master_id=hashlib.sha256((dest/(w['title']+'.wav')).read_bytes()).hexdigest()[:16]
w['vocal']=dict(id=take_id,masterId=master_id,voiceName='绮萱 · 双声部' if guide else '清亮女声 × 绮萱',
    durationMs=round(seconds*1000),bandTrimDb=0)
(source/'studio.json').write_text(json.dumps(w,ensure_ascii=False),encoding='utf8')
mask=active>.72
def gap(x,y):
    return np.round(np.percentile((db(env(x))-db(env(y)))[mask],[10,50,90]),2).tolist()
report=dict(seconds=seconds, LUFS=round(level(mix),2),peak_dB=round(float(db(abs(mix).max())),2),
    TV_LUFS=round(tv_lufs,2),TV_correlation=round(correlation,4),
    TV_limited=round(float(np.mean(peak*tv_gain>amp(-3))),5),
    limiting=round(float(np.mean(over)),5),lead_minus_band_dB=gap(lead,music),
    presence_dB=gap(band(lead,1100,4200),band(music,1100,4200)),
    mono_loss_dB=round(float(db(np.std(mix.mean(axis=1))/np.std(mix))),2))
print(report)
(source/'metrics.json').write_text(json.dumps(report,indent=2))
