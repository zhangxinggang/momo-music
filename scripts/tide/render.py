# Render with the studio's DiffSinger, loading weights once per process.
import sys, os, time, json, runpy, argparse
from pathlib import Path
from cast import session,color,convert,root,resample_poly
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt, lfilter,stft,istft
from scipy.ndimage import gaussian_filter
parser=argparse.ArgumentParser()
parser.add_argument("--probe",action="store_true")
parser.add_argument("ids",nargs="+")
parser.add_argument("--threads",type=int,default=3)
opt=parser.parse_args()
home=Path(os.environ['LOCALAPPDATA'])/'studio.momo.music/singing/qixuan/models'
sys.argv=["qixuan-singer.py","--bank",str(home/"Qixuan_v2.7.0_DiffSinger_OpenUtau"),
          "--vocoder",str(home/"pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.onnx"),
          "--score","queue","--out","queue","--duration-ms","0","--steps","8","--threads",str(opt.threads)]
engine=runpy.run_path(str(Path(__file__).resolve().parents[1]/'qixuan-singer.py'))
rate=24000
encoder=session("tone_encoder.onnx")
converter=session("tone_converter.onnx")
read=lambda p:json.loads(p.read_text("utf8"))
def process(i):
    folder=Path('outputs/tide')/i
    w=read(folder/'work.json')
    style=read(folder/'direction.json')
    speaker=np.load(root/(str(style['sid'])+'.npy'))
    target=folder/(w['vocal']['id']+'.wav')
    if target.exists() and not opt.probe:return
    segs=read(folder/'segments.json')
    engine['ort'].set_seed(2300+int(i))
    text=[s['text'].replace('<SP>','').replace(' ','') for s in segs]
    result=np.zeros(24*w['vocal']['durationMs'])
    cache={}
    start=time.monotonic()
    for idx,s in enumerate(segs):
        a,b=[t*24 for t in s['time']]
        chorus=any(sec['role']=='chorus' and sec['start'] <= (a/rate+.2)*w['bpm']/60 < sec['end'] for sec in w['sections'])
        key=(chorus,s['phoneme'],s['note_pitch'],s['note_type'])
        timing=np.cumsum(np.fromstring(s['duration'],sep=" "))
        cached=cache.get(key)
        if cached and np.max(abs(timing-cached[0]))<=.025:
            x=cached[1].copy()
        else:
            x=engine['render_phrase'](s,chorus,style)
            y=resample_poly(x,147,160)
            source=color(encoder,y)
            z=convert(converter,y,source,speaker)
            z=resample_poly(z,160,147)[:len(x)]
            z=np.pad(z,(0,len(x)-len(z)))
            z*=np.linalg.norm(x)/max(.0001,np.linalg.norm(z))
            # Apply the converted speaker's local spectral envelope to the singer's
            # harmonics. Speech conversion on its own smears sustained notes.
            def bands(x):
                return stft(x,rate,nperseg=1024,noverlap=832)[2]
            X,Z=bands(x),bands(z)
            def smooth_env(S):
                return gaussian_filter(np.log(abs(S)+.00004),(6,3))
            diff=smooth_env(Z)-smooth_env(X)
            diff-=np.mean(diff[:160],axis=0)
            diff*=np.clip((8500-np.arange(513)[:,None]*rate/1024)/4000,0,1)
            y=istft(X*np.exp(np.clip(diff*.92,-1.4,1.2)),rate,nperseg=1024,noverlap=832)[1][:len(x)]
            y*=np.linalg.norm(x)/max(.0001,np.linalg.norm(y))
            x=y
            cache[key]=(timing,x.copy())
        if opt.probe:
            sf.write(root/f'test{i}.wav',x*.78/np.max(abs(x)),rate)
            return
        x=x[:b-a]
        assert np.isfinite(x).all() and np.max(abs(x))>.002
        x *= np.minimum(1,np.minimum(np.arange(len(x))/144,np.arange(len(x))[::-1]/(3240 if idx==len(segs)-1 else 288)))
        result[a:a+len(x)]=x*(1.19 if chorus else .91)
        print(i,idx+1,len(segs),round(time.monotonic()-start,1),text[idx],flush=True)
    # Low-cut, dynamic de-essing, restrained compression and peak protection.
    x=sosfilt(butter(2,65,fs=rate,btype="highpass",output="sos"),result)
    def smooth(x):
        c=1/(rate*.032)
        return np.sqrt(lfilter([c],[1,c-1],x*x))
    hi=sosfilt(butter(1,5500,fs=rate,btype="highpass",output="sos"),x)
    env=smooth(x)
    x-=hi*np.clip((smooth(hi)/(env+1e-6)-.26)*.85,.03,.5)
    x*=np.clip(.23+env/0.001,0,1)
    x/=max(.001,np.percentile(abs(x),99.8))
    x=.88*np.tanh(1.03*x)
    tmp=target.with_suffix('.part.wav')
    sf.write(tmp,x,rate,subtype="PCM_16")
    tmp.replace(target)
    print("DONE",i,w['title'],target,round(time.monotonic()-start),flush=True)
for i in opt.ids:
    i=i.zfill(2)
    deadline=time.monotonic()+5400
    while not (Path('outputs/tide')/i/'work.json').exists() and time.monotonic()<deadline:
        time.sleep(3)
    try:
        process(i)
    except Exception:
        import traceback
        traceback.print_exc()
        print('FAILED',i,flush=True)
