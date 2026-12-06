"""Measure local masters with BS.1770 weighting. Keep the full section map for review."""
import json, csv, os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
import soundfile as sf
from scipy.signal import resample_poly
from scipy.ndimage import maximum_filter1d, gaussian_filter1d
import pyloudnorm as pyln

root=Path(os.environ.get("MOMO_ALBUM","outputs/tide-live"))
rate=24000
meter=pyln.Meter(rate)
def db(v): return 20*np.log10(np.maximum(1e-9,v))
def measure(x):return meter.integrated_loudness(x)
def peak_envelope(y):
    # Include interpolation peaks in the local gain control. Overlap both sides
    # of each chunk so a boundary never creates a false transient.
    peaks=np.empty(len(y),dtype=np.float32)
    for i in range(0,len(y),rate*10):
        end=min(len(y),i+rate*10)
        start=max(0,i-96)
        high=resample_poly(y[start:end+96],4,1,axis=0)
        frames=high[4*(i-start):4*(end-start)].reshape(end-i,-1)
        peaks[i:end]=np.max(np.abs(frames),axis=1)
    return peaks

def true_peak(y):
    return float(peak_envelope(y).max())
def finish(y,target):
    # Linked stereo gain with a 10 ms look-ahead. Preserve transient shape.
    y=y*10**((target-measure(y))/20)
    pk=maximum_filter1d(peak_envelope(y),481)
    for _ in range(3):
        ctrl=np.minimum(1,.865/np.maximum(pk[::24],1e-6))
        ctrl=gaussian_filter1d(ctrl,2)
        gain=np.interp(np.arange(len(y)),np.arange(len(ctrl))*24,ctrl)
        result=y*gain[:,None].astype(np.float32)
        gap=target-measure(result)
        if gap<.08:
            break
        makeup=10**(min(gap,1)/20)
        y*=makeup
        pk*=makeup
    y=result
    y*=min(1,.883/true_peak(y))
    return y
def audit(d):
    w=json.loads((d/'studio.json').read_bytes())
    oldfile=Path('outputs/tide')/d.name/'完整混音.wav'
    if oldfile.exists():
        old,s=sf.read(oldfile,dtype='float32')
    else:
        with (root/'响度核验.csv').open(encoding='utf-8-sig') as f:
            previous=next(r for r in csv.reader(f) if r[0]==d.name and r[1]==w['title'])
        old=None
    path=d/'完整混音.wav'
    raw=d/'桌面回放.wav'
    if not raw.exists():raw.write_bytes(path.read_bytes())
    y,s2=sf.read(raw,dtype='float32')
    assert s2==rate and (old is None or (s==s2 and y.shape==old.shape))
    y=finish(y,-14.0)
    sf.write(path,y,rate,subtype="PCM_16")
    y,_=sf.read(path,dtype='float32')
    def cut(z,k):
        return z[round(k["start"]*60*rate/w['bpm']):round(k["end"]*60*rate/w['bpm'])]
    def lift(z):
        levels={role:[measure(cut(z,k)) for k in w['sections'] if k['role']==role] for role in ('verse','chorus')}
        return max(levels['chorus'])-np.mean(levels['verse'])
    reading=[measure(old) if old is not None else float(previous[2]),measure(y),db(true_peak(y)),lift(old) if old is not None else float(previous[5]),lift(y)]
    row=[d.name,w['title'],*[round(v,2) for v in reading]]
    print(*row,flush=True)
    assert np.isfinite(reading).all() and reading[2]<-1
    return row
if __name__=='__main__':
    with ThreadPoolExecutor(max_workers=int(os.environ.get("MOMO_LEVEL_WORKERS","1"))) as pool:
        rows=list(pool.map(audit,(root/f'{i:02}' for i in range(1,21))))
    with (root/'响度核验.csv').open('w',encoding='utf-8-sig',newline='') as f:
        out=csv.writer(f)
        out.writerow(['编号','曲名','旧版 LUFS-I','重制 LUFS-I','重制峰值 dBTP (4x)','旧版最强副歌对主歌 LU','重制最强副歌对主歌 LU'])
        out.writerows(rows)
