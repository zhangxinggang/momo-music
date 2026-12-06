"""Rebalance the existing recorded performances. Never writes the library."""
import json, hashlib, uuid, shutil, sys
from pathlib import Path
import numpy as np
from scipy.signal import butter, sosfilt
from scipy.ndimage import gaussian_filter1d
import soundfile as sf

source = Path("outputs/tide")
album = Path("outputs/tide-live")
# Chorus lift (dB), presence, body, mix levels for drums / bass / comp / pad.
profiles=[
 (3, -.7,1, 68,78,87,44), (4, -1,1, 89,85,82,52),
 (2, -1,1.5, 60,76,91,50), (3, 1,0, 82,87,86,39),
 (3, -2,2, 81,75,84,46), (2, .5,.5, 57,80,89,41),
 (4, 1,.5, 92,89,87,60), (2, -.5,1, 48,72,93,46),
 (3, -1,1, 85,89,83,39), (3, 1,0, 85,88,83,45),
 (2, .7,1, 44,72,87,33), (4, -1,1.5, 82,85,84,62),
 (2, .5,.5, 61,83,86,43), (2, -1,1, 46,68,89,46),
 (4, 1,.5, 90,92,84,48), (3, 0,1, 82,88,91,43),
 (3, 1,0, 87,90,79,46), (2, .5,1, 50,70,93,41),
 (4, .3,.5, 92,90,84,51), (3, -1,1, 77,86,91,60)]
def gain(db):return 10**(db/20)
def rms(y):return max(1e-8,float(np.sqrt(np.mean(y*y))))

def remaster(i):
    n=f'{i:02}'
    d=album/n
    d.mkdir(parents=True, exist_ok=True)
    src=source/n
    w=json.loads((src/'studio.json').read_bytes())
    lift,high,body,*levels=profiles[i-1]
    v=w['vocal']
    x,sr=sf.read(src/(v['id']+'.wav'),dtype='float32')
    assert sr==24000 and x.shape[1]==2
    def filter_band(x,cut,kind):
        return sosfilt(butter(2,cut,fs=sr,btype=kind,output='sos'),x,axis=0).astype('f')
    # Denoise the room tail separately from the centered singer.
    mid=x.mean(1)
    x=mid[:,None]+.68*(x-mid[:,None])
    x=filter_band(x,70,'highpass')
    x=filter_band(x,9650,'lowpass')
    def power(a):
        n=len(a)//240
        return gaussian_filter1d(np.mean(a[:n*240].reshape(n,-1)**2,axis=1),2.3)
    def envelope(g):
        return np.interp(np.arange(len(x)),np.arange(len(g))*240+120,g).astype('f')[:,None]
    hiss=filter_band(x,5100,'highpass')
    full=power(x)
    x-=hiss*envelope(np.clip((power(hiss)/(full+1e-10)-.07)*1.8,.06,.51))
    x+=filter_band(x,[220,680],'bandpass')*(gain(body)-1)
    x+=filter_band(x,[1950,3900],'bandpass')*(gain(high)-1)
    db=10*np.log10(full+1e-10)
    # Soft expansion under the noise floor, gentle compression on isolated peaks.
    x*=envelope(gain(np.clip((db+50)*.5,-12,0)-np.clip((db+19)*.32,0,4)))
    pace=60/w['bpm']
    choruses=[s for s in w['sections'] if s['role']=='chorus']
    gains=np.ones(len(full))
    times=np.arange(len(full))*.01
    def region(sec):return (times>=sec['start']*pace)&(times<sec['end']*pace)
    verse=[s for s in w['sections'] if s['role']=='verse']
    def level(sec):
        return rms(x[round(sec['start']*pace*sr):round(sec['end']*pace*sr)])
    base=np.median([level(s) for s in verse])
    for s in w['sections']:
        if s['role'] in ('outro','intro'):continue
        if s in choruses:
            goal=lift*(.65+.35*(choruses.index(s)+1)/len(choruses))
        else:goal=-.6 if s['role']=='bridge' else 0
        gains[region(s)]=np.clip(base*gain(goal)/level(s),.66,1.55)
    x*=envelope(gaussian_filter1d(gains,10))
    x*=.077/rms(x)
    x=.52*np.tanh(x/.52)
    assert np.isfinite(x).all()
    v['id']=hashlib.sha256(x.tobytes()).hexdigest()[:16]
    sf.write(d/(v['id']+'.wav'),x,sr,subtype="PCM_16")
    w['id']=str(uuid.uuid5(uuid.UUID(w['id']),'live-v1'))
    for key,vol in zip(['drums','bass','chords','strings'],levels):
        w['mood']['band']['mix'][key]['level']=vol
    # Automate existing parts only. Drop the drum and pad before the last entrance.
    for e in w['arrangement']['events']:
        t=e['beat']
        emphasis=1
        if any(0<s['start']-t<=2 for s in choruses):
            emphasis=.36 if e['part'] in ['drums','strings'] else .82
        elif any(s['start']<=t<s['end'] for s in choruses):
            emphasis=1.13 if t>=choruses[-1]['start'] else 1.04
        elif e['part']=='strings':emphasis=.75
        e['velocity']=round(min(1,e['velocity']*emphasis),5)
    for file in ['direction.json','segments.json','歌词.txt']:
        shutil.copyfile(src/file,d/file)
    (d/'studio.json').write_bytes(json.dumps(w,ensure_ascii=False,separators=(',',':')).encode())
    print(n,w['title'],v['id'],round(rms(x),4),flush=True)
if __name__=='__main__':
    for i in list(map(int,sys.argv[1:])) or range(1,21):remaster(i)
