"""Render the original notation with the studio's installed Mandarin virtual instrument."""
from pathlib import Path
import numpy as np
import os, sys, time, json, runpy, hashlib
import soundfile as sf
root=Path('outputs/afterhours')
home=Path(os.environ['LOCALAPPDATA'])/'studio.momo.music/singing/qixuan/models'
ids=sys.argv[1:] or [str(i) for i in range(1,31)]
sys.argv=['singer','--bank',str(home/'Qixuan_v2.7.0_DiffSinger_OpenUtau'),
 '--vocoder',str(home/'pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.onnx'),
 '--score','queue','--out','queue','--duration-ms','0','--steps','8','--threads',os.environ.get('MOMO_RENDER_THREADS','4')]
engine=runpy.run_path('scripts/qixuan-singer.py')
rate=44100
load=lambda p:json.loads(p.read_text('utf8'))
def sing(n):
    directory=root/f'{n:02}'
    start=time.monotonic()
    while not (directory/'segments.json').exists():
        if time.monotonic()-start>3600: raise RuntimeError('waiting for song material')
        time.sleep(4)
    if (directory/'raw.wav').exists():return
    score=load(directory/'work.json')
    segs=load(directory/'segments.json')
    spec=load(directory/'production.json')
    assert hashlib.sha256((directory/'segments.json').read_bytes()).hexdigest()==spec['digest']
    engine['ort'].set_seed(6101+n)
    result=np.zeros(round(score['vocal']['durationMs']*rate/1000))
    start=time.monotonic()
    cache={}
    for i,s in enumerate(segs):
        a,b=[round(t*rate/1000) for t in s['time']]
        chorus=s['section']=='chorus'
        style=dict(gender=[-.17,.04,-.33,-.07,-.26,.09][(n-1)%6],speed=1.02+(n%3)*.025,
                   air=-.018 if chorus else .008,vib=.185 if chorus else .095,hz=5.05+.115*(n%5))
        key=(chorus,s['phoneme'],s['note_pitch'],s['note_type'])
        timing=np.cumsum(np.fromstring(s['duration'],sep=' '))
        prev=cache.get(key)
        if prev and np.max(abs(prev[0]-timing))<.026:x=prev[1].copy()
        else:
            x=engine['render_phrase'](s,chorus,style)
            cache[key]=(timing,x.copy())
        assert np.isfinite(x).all() and np.max(abs(x))>.005
        size=min(len(x),b-a)
        ramp=np.linspace(0,1,240)
        x[:240]*=ramp
        x[size-240:size]*=ramp[::-1]
        result[a:a+size]+=x[:size]
        print(n,i+1,'/',len(segs),round(time.monotonic()-start,1),s['text'].replace(' ','').replace('<SP>',''),flush=True)
    tmp=directory/'rendering.wav'
    sf.write(tmp,result,rate,subtype='FLOAT')
    tmp.replace(directory/'raw.wav')
    print('DONE',n,round(time.monotonic()-start,2),flush=True)
for i in ids:
    try:sing(int(i))
    except Exception:
        import traceback
        traceback.print_exc()
        print('FAILED',i,flush=True)

