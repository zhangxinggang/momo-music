"""Print a second, stereo take with a short room tail and tempo-synced echoes."""
from pathlib import Path
import hashlib,json
import numpy as np
import soundfile as sf
from scipy.signal import butter,sosfilt,oaconvolve

def stereo(folder,w):
    file=folder/(w['vocal']['id']+'.wav')
    if not file.exists():return
    tempo=w['bpm']
    rng=np.random.default_rng(732+int(folder.name))
    lead,sr=sf.read(file,dtype='float32')
    assert sr==24000
    fx=np.ones_like(lead)*.045
    for section in w['sections']:
        if section['role']=='chorus':
            start,end=[int(section[k]*60*sr/tempo) for k in ('start','end')]
            fx[start:end]=.135
            fx[start:start+1200]=np.linspace(.045,.135,1200)
            fx[end-5000:end]=np.linspace(.135,.045,5000)
    def band(s,low,high):
        return sosfilt(butter(2,[low,high],fs=sr,btype='bandpass',output='sos'),s).astype('f')
    lead=lead+.115*band(lead,140,740)-.075*band(lead,2900,6300)
    wet=band(lead,250,6000)
    t=np.arange(round(sr*1.75))/sr
    result=np.empty((len(lead),2),dtype='f')
    for ch in [0,1]:
        tail=rng.standard_normal(len(t))*np.exp(-t*(5 if tempo>=110 else 4.3))*(t>.038)
        tail=band(tail,300,6200)
        tail/=np.linalg.norm(tail)
        reverb=oaconvolve(wet,tail)[:len(lead)]
        reverb*=np.linalg.norm(lead)/max(.001,np.linalg.norm(reverb))
        echo=np.zeros_like(lead)
        dt=round((.75 if ch==0 else 1)*60*sr/tempo)
        echo[dt:]=wet[:-dt]
        twin=np.roll(wet,round((.019 if ch==0 else .027)*sr))
        result[:,ch]=lead+fx*twin+reverb*(.125+fx*.3)+echo*(.042+fx*.25)
    # Leave space for the instruments at the desktop's default 85/50 mix.
    peak=np.max(abs(result))
    rms=np.sqrt(np.mean(result*result))
    result*=np.clip(.062*peak/rms,.23,.34)/peak
    take=hashlib.sha256(result.tobytes()).hexdigest()[:16]
    sf.write(folder/(take+'.wav'),result,sr,subtype="PCM_16")
    return take

def finish(folder):
    src=folder/'work.json'
    if not src.exists():return
    w=json.loads(src.read_text('utf8'))
    dest=folder/'studio.json'
    if dest.exists():return
    take=stereo(folder,w)
    if not take:return
    w['vocal']['id']=take
    dest.write_bytes(json.dumps(w,ensure_ascii=False,separators=(',',':')).encode())
    print("MIX",folder.name,w['title'],take,flush=True)
if __name__=='__main__':
    import sys
    for n in sys.argv[1:] or range(1,21):finish(Path('outputs/tide')/str(n).zfill(2))
