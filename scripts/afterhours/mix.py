"""Offline stereo mix of studio projects with the project's local GM instrument bank."""
from pathlib import Path
from functools import lru_cache
import argparse, json, time, sys, subprocess, hashlib
import numpy as np
import soundfile as sf
from scipy import signal
from scipy.ndimage import gaussian_filter1d, maximum_filter1d
import imageio_ffmpeg
import pyloudnorm as pyln

ROOT=Path(__file__).resolve().parents[2]
album=ROOT/'outputs'/'afterhours'
fs=44100
meter=pyln.Meter(fs)
hop=441
def amp(d): return 10.**(d/20)
def db(y): return 20*np.log10(np.maximum(y,1e-8))
def rms(y):return np.sqrt(np.mean(y*y)+1e-12)
def blocks(x):
    return np.sqrt(np.mean(x[:len(x)//hop*hop].reshape(len(x)//hop,-1)**2,axis=1)+1e-12)
def smooth(env,n,width=3):
    return np.interp(np.arange(n,dtype='f'),np.arange(len(env))*hop+hop//2,gaussian_filter1d(env,width)).astype('f')
def filt(x,band,kind='bandpass',order=2):
    return signal.sosfilt(signal.butter(order,band,btype=kind,fs=fs,output='sos').astype('f'),x,axis=0)
def hashfile(f):
    with f.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()
def timebase(length):return np.arange(round(length*fs),dtype='f')/fs
def stereo_room(x,rng,length,delay):
    # Decorrelated stereo returns with a short predelay for the consonants.
    out=np.zeros((len(x),2),dtype='f')
    for c in range(2):
        t=timebase(length)
        ir=filt(rng.standard_normal(len(t)).astype('f'),[350,6500])*np.exp(-6.6*t/length)
        ir/=np.sqrt(np.sum(ir**2))
        d=round((delay+c*.004)*fs)
        out[d:,c]=signal.oaconvolve(x,ir)[:len(x)-d]
    return out

@lru_cache(80)
def source(name,key):
    x,sr=sf.read(ROOT/'static/samples/gm'/name/key,dtype='float32',always_2d=True)
    x=x.mean(axis=1)
    assert sr==fs
    # Cut codec headroom, preserving the hammer, bow, or pluck.
    onset=np.flatnonzero(abs(x)>np.max(abs(x))*.007)[0]
    return x[max(0,onset-80):]
@lru_cache(260)
def pitched(name,midi):
    ref=min([i*12+p for i in range(3,9) for p in [0,5] if i*12+p<=96],key=lambda n:abs(n-midi))
    key=('F' if ref%12 else 'C')+str(ref//12-1)+'.mp3'
    x=source(name,key)
    ratio=2**((midi-ref)/12)
    y=np.interp(np.arange(0,len(x)-1,ratio),np.arange(len(x)),x).astype('f')
    if name!='acoustic_bass':y=filt(y,110,'highpass')
    return y/max(.0001,rms(y[:fs//3]))
def percussion(rng,style,seed):
    t=timebase(.56)
    f=[45,48,50,44,54][seed%5]
    noise=rng.standard_normal(len(t)).astype('f')
    kick=(np.sin(2*np.pi*(f*t+2.5*(1-np.exp(-t*54))))*np.exp(-t*13)+.082*noise*np.exp(-t*450))
    hat=filt(noise,7500,'highpass',3)
    tone=186+(seed%6)*7
    snare=.47*np.sin(2*np.pi*(tone*t+.38*(1-np.exp(-55*t))))*np.exp(-26*t)
    snare+=filt(noise,[1250,11700])*(.47*np.exp(-t*22)+.33*np.exp(-t*53))
    if style in ('club','street','guitar','soul','coast'):
        for delta in [.009,.018,.027]:
            d=int(delta*fs)
            snare[d:]+=.28*filt(noise,[920,5900])[:-d]*np.exp(-t[:-d]*27)
    elif style in ('felt','keys','harp'):
        snare=snare*.75+.17*np.sin(2*np.pi*997*t)*np.exp(-t*130)
    tail=timebase(1.9)
    cym=filt(rng.standard_normal(len(tail)).astype('f'),[4800,15500])*np.exp(-tail*3.8)
    drums={36:kick,38:snare,42:hat[:5100]*np.exp(-t[:5100]*67),46:hat*np.exp(-t*11),49:cym}
    for pitch,hz in [(45,137),(43,103)]:
        drums[pitch]=(np.sin(2*np.pi*(hz*t+.7*(1-np.exp(-t*55))))+.17*noise*np.exp(-t*40))*np.exp(-t*15)
    for pitch,x in drums.items():
        x[:36]*=np.linspace(0,1,36)
        x[-128:]*=np.linspace(1,0,128)
        drums[pitch]=x/max(.0001,rms(x[:3300]))
    return drums

def band(w,spec,length,rng):
    seed=int(spec['id'])
    spb=60/w['bpm']
    mode=w['mood']['style']
    gentle=mode=='ballad'
    style=spec['style']
    lead=w['mood']['instrument']
    sounds=w['mood']['band']['sounds']
    comp=sounds['chords']
    pad=sounds['strings']
    arr=w['arrangement']['events']
    mix=np.zeros((length,2),'f')
    dry=np.zeros_like(mix)
    kit=percussion(rng,style,seed)
    bybar=[[] for _ in range(w['bars'])]
    for e in arr:bybar[int(e['beat']//4)].append(e)
    def put(bus,y,beat,pan,vol):
        start=round(beat*spb*fs)
        if start<0:y=y[-start:];start=0
        n=min(len(y),length-start)
        if n<=0:return
        bus[start:start+n,0]+=y[:n]*(vol*np.sqrt(1-pan))
        bus[start:start+n,1]+=y[:n]*(vol*np.sqrt(1+pan))
    def play(name,key,at,beats,gain,pan):
        y=pitched(name,key)
        bowed=name in ['violin','harmonica']
        bass=name=='acoustic_bass'
        n=min(round(beats*spb*fs),len(y))
        x=y[:n].copy()
        a=min(round(fs*(.082 if bowed else .004 if bass else .001)),n//2)
        b=min(round(fs*(.25 if bowed else .095 if bass else .17)),n//2)
        if a:x[:a]*=np.linspace(0,1,a)
        if b:x[-b:]*=np.linspace(1,0,b)**1.35
        if bowed:x*=.68+.32*np.sin(np.linspace(0,np.pi,n))
        put(dry if bass else mix,x,at,pan,gain)
    first=next(s['start'] for s in w['sections'] if s['role']=='chorus')
    last=max(s['start'] for s in w['sections'] if s['role']=='chorus')
    sung={k for word in w['words'] for k in word['notes']}
    for note in w['notes']:
        if note['id'] not in sung:
            pitch=note['pitch']+(12 if note['pitch']<55 else 0)
            play(lead,pitch,note['beat'],note['length']+.34,.036*note['velocity']**.68,.08)
    for bar,events in enumerate(bybar):
        at=bar*4
        sec=next(s for s in w['sections'] if s['start']<=at<s['end'])
        role=sec['role']
        hook=role=='chorus'
        end=bar==w['bars']-1
        opening=role=='intro'
        brief=at+4==last
        if hook:weight=1.13 if at>=last else 1
        elif opening or role=='outro':weight=.54
        elif role=='bridge':weight=.71
        else:weight=.62 if at<first else .83
        if brief:weight*=.67
        voicing=sorted({e['pitch'] for e in events if e['part']=='chords'})
        for e in events:
            part,key,amount,beat,dur=(e[k] for k in ['part','pitch','velocity','beat','length'])
            if brief and beat>=at+3:continue
            weight0=amount**.68
            if part=='bass':
                play('acoustic_bass',key,beat,dur+.12,.047*weight0*weight,0)
                if hook and beat==at and style in ['street','club','guitar','coast','soul']:
                    play('acoustic_bass',key+12,beat+.77,.28,.017*weight0,-.05)
            elif part=='chords':
                spread=-.34+(key-50)*.021
                play(comp,key,beat+rng.uniform(0,.014),dur+.29,.032*weight0*(.75+weight*.25),spread)
            elif part=='strings':
                play(pad,key,beat+.02,dur,.015*weight0*(1 if hook else .68),.42)
            else:
                if end or (opening and gentle) or (role=='outro' and not hook): continue
                if gentle and not hook and key==38 and beat==at+1:continue
                if gentle and at<first and key!=36:continue
                v={36:.087,38:.053,45:.055,43:.056,42:.043,46:.027,49:.027}[key]
                offset=(.014 if key==38 else 0 if key==36 else rng.uniform(-.008,.009))
                put(dry,kit[key],beat+offset,{36:0,38:.075,45:-.28,43:.32,42:.44,46:.51,49:-.45}[key],weight*weight0*v)
        # A different hand pattern, pick and register for the answering part.
        if end or len(voicing)<3:continue
        alt='acoustic_guitar_steel' if 'piano' in comp else 'electric_piano_1'
        if style in ('harp','air'):alt='orchestral_harp'
        if style in ('coast','keys','soul'):alt='acoustic_guitar_nylon'
        figure=[[(.5,2),(1,1),(2.5,0),(3,1)],[(.75,1),(1.5,2),(2.5,1),(3.5,0)],
            [(.5,1),(1.5,2),(2,0),(3.5,2)],[(.5,0),(1,1),(2,2),(3,1),(3.5,2)],
            [(0,0),(.75,2),(1.5,1),(2.75,2),(3.5,1)],[(0,1),(1.5,0),(2.5,2),(3,1)]][seed%6]
        for k,(pos,j) in enumerate(figure):
            if (brief and pos>2) or (not hook and not opening and bar%2==1 and k%2==1):continue
            pitch=voicing[(j+bar%2)%3]+12
            play(alt,pitch,at+pos+rng.uniform(.002,.018),1.54 if gentle else .86,
                 (.009 if hook else .0068)*(.8 if k%2 else 1),.58)
        if hook and bar%4==3 and not brief:
            for j,off in enumerate((3.42,3.75)):
                put(dry,kit[38],at+off,.17+j*.1,.007+j*.004)
        if at+4 in (first,last):
            x=kit[49][:int(fs*spb*1.2)][::-1].copy()
            x*=np.linspace(0,1,len(x))**2
            put(mix,x,at+2.8,-.55,.009)
    mix+=stereo_room(mix.mean(axis=1),rng,.91,.014)*.13
    mix-=.13*filt(mix,[1300,4100])
    mix+=dry
    return filt(mix,32,'highpass')


def voice(x,w,segments,rng):
    n=len(x)
    x=filt(x,89,'highpass')
    # Dynamic de-essing and restrained breath control, with per-take trim.
    hiss=filt(x,[5200,13000])
    levels=blocks(x)
    x-=hiss*smooth(np.clip((blocks(hiss)/(levels+.0005)-.29)*1.05,.025,.53),n,1.3)
    x+=.12*filt(x,[1900,4300])-.10*filt(x,[210,430])
    level=blocks(x)
    x*=smooth(np.clip(.23+level/.002,0,1),n,1.25)
    for s in segments:
        a,b=[round(t*fs/1000) for t in s['time']]
        y=x[a:b]
        gain=.056/max(.005,rms(y))
        y*=np.clip(gain,.56,2.1)*(1.14 if s['section']=='chorus' else 1)
    x*=smooth(amp(-np.maximum(db(blocks(x))+22,0)*.53),n,2.5)
    x/=np.percentile(abs(x),99.96)*1.32
    x=np.tanh(x).astype('f')
    mono=signal.resample_poly(x,80,147)
    stereo=np.column_stack((x,x))
    wet=stereo_room(x,rng,1.16 if w['bpm']>104 else 1.54,.034)
    stereo+=.093*wet
    # Slap and wide tempo delay returns are filtered to leave sibilants in the centre.
    tap=filt(x,[520,4800])
    for delay,g,c in [(.047,.043,0),(.075,.038,1),(45/w['bpm'],.047,1),(60/w['bpm'],.031,0)]:
        lag=round(fs*delay)
        stereo[lag:,c]+=tap[:-lag]*g
    return stereo,mono

def peak4(y):
    peak=0
    for a in range(0,len(y),fs*4):
        z=y[max(0,a-48):a+fs*4+48]
        peak=max(peak,float(np.max(abs(signal.resample_poly(z,4,1,axis=0)))))
    return peak

def limit(y):
    # 1 ms control rate, stereo-linked peaks, 8 ms look-ahead.
    total=len(y)
    pk=np.max(abs(np.pad(y,((0,-total%44),(0,0)))).reshape(-1,88),axis=1)
    ceiling=.826
    pk=maximum_filter1d(pk,19)
    gain=gaussian_filter1d(np.minimum(1,ceiling/(pk+.000001)),2)
    gain=np.interp(np.arange(total,dtype='f'),np.arange(len(pk))*44+22,gain).astype('f')
    y*=gain[:,None]
    return float(db(gain.min()))
def finish(y):
    y*=amp(-14-meter.integrated_loudness(y))
    reduction=limit(y)
    delta=-14-meter.integrated_loudness(y)
    if delta>.07:
        y*=amp(min(1.8,delta))
        limit(y)
    peak=peak4(y)
    if peak>.87:y*=.87/peak
    return reduction
def encode(folder,w,spec):
    cmd=[imageio_ffmpeg.get_ffmpeg_exe(),'-loglevel','error','-y','-i',str(folder/'master.wav')]
    if (album/'cover.jpg').is_file():
        cmd+=['-i',str(album/'cover.jpg'),'-map','0:a','-map','1:v','-c:v','copy','-disposition:v','attached_pic']
    cmd+=['-c:a','libmp3lame','-b:a','256k','-id3v2_version','3','-metadata','title='+w['title'],
     '-metadata','artist=Momo Music','-metadata','album=把夜唱到天亮','-metadata','track='+spec['id']+'/30',
     '-metadata','genre=Mandopop',str(folder/'song.mp3')]
    subprocess.run(cmd,check=True)
def mix(number,only_mp3=False):
    start=time.monotonic()
    folder=album/f'{number:02}'
    load=lambda name: json.loads((folder/name).read_text('utf8'))
    w=load('work.json')
    segs=load('segments.json')
    spec=load('production.json')
    if only_mp3:
        encode(folder,w,spec)
        return
    assert spec['digest']==hashfile(folder/'segments.json')
    raw,sr=sf.read(folder/'raw.wav',dtype='float32')
    length=len(raw)
    assert sr==fs and length==round(fs*w['vocal']['durationMs']/1000)
    rng=np.random.default_rng(14283+number)
    vocal,mono=voice(raw,w,segs,rng)
    sf.write(folder/'vocal.wav',mono,24000,subtype='PCM_16')
    backing=band(w,spec,length,rng)
    # Balance phrases and align section levels to a pop chorus lift without flattening the verse.
    ve=blocks(vocal)
    be=blocks(backing)
    backing*=smooth(amp(-np.clip((db(ve)+42)/22,0,1)*1.45),length,6)[:,None]
    be=blocks(backing)
    gains=np.zeros(len(ve),'f')
    voicegain=np.ones(len(ve),'f')
    summary=[]
    for s in w['sections']:
        role=s['role']
        a,b=[round(s[k]*60/w['bpm']*fs/hop) for k in ['start','end']]
        v=ve[a:b];inst=be[a:b]
        sung=v>.009
        level=rms(inst)
        focus=float(rms(v[sung])) if sung.any() else 0.
        target={'intro':.070,'verse':.068,'bridge':.077,'chorus':.118,'outro':.069}[role]
        if sung.mean()<.2:
            desired=target*1.28
        else:
            voicegain[a:b]=target/max(.01,focus)
            desired=target*amp(-3.65 if role=='chorus' else -4.15)
        gains[a:b]=desired/max(.0005,level)
        summary.append(dict(section=role,voice=round(focus,4),band=round(float(level),4)))
    vocal*=smooth(voicegain,length,8)[:,None]
    backing*=smooth(gains,length,10)[:,None]
    fade=np.linspace(1,0,round(fs*.78),dtype='f')**1.6
    backing[-len(fade):]*=fade[:,None]
    backing[:250]*=np.linspace(0,1,250)[:,None]
    sf.write(folder/'backing.flac',backing,fs,subtype='PCM_24')
    # Store the matching lead stem for listening and level checks before the shared limiter.
    sf.write(folder/'lead.flac',vocal,fs,subtype='PCM_24')
    for row,s in zip(summary,w['sections']):
        a,b=[round(s[k]*60/w['bpm']*fs) for k in ['start','end']]
        ve,be=blocks(vocal[a:b]),blocks(backing[a:b])
        mask=ve>.008
        if np.mean(mask)>.25:row['active_delta_db']=round(float(db(rms(ve[mask])/rms(be[mask]))),2)
    x=vocal+backing
    assert np.max(abs(vocal))<1 and np.max(abs(backing))<1
    del vocal,backing,raw
    compression=finish(x)
    sf.write(folder/'master.wav',x,fs,subtype='PCM_16')
    encode(folder,w,spec)
    x,sr=sf.read(folder/'master.wav',dtype='float32')
    for row,s in zip(summary,w['sections']):
        a,b=[round(s[k]*60/w['bpm']*fs) for k in ['start','end']]
        row['lufs']=round(float(meter.integrated_loudness(x[a:b])),2)
    lift=max(r['lufs'] for r in summary if r['section']=='chorus')-np.mean([r['lufs'] for r in summary if r['section']=='verse'])
    report=dict(id=number,title=w['title'],seconds=round(length/fs,3),lufs=round(float(meter.integrated_loudness(x)),2),
                dbtp=round(float(db(peak4(x))),2),reduction=round(compression,2),lift=round(lift,2),
                stereo=round(float(db(rms(x[:,0]-x[:,1])/rms(x.sum(axis=1)))),2),
                elapsed=round(time.monotonic()-start,1))
    print(report,flush=True)
    report.update(sections=summary,hashes={f:hashfile(folder/f) for f in ['raw.wav','work.json','master.wav','vocal.wav','segments.json']})
    (folder/'mix.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('numbers',nargs='*',type=int)
    parser.add_argument('--follow',action='store_true')
    parser.add_argument('--mp3',action='store_true')
    args=parser.parse_args()
    remaining=args.numbers or list(range(1,31))
    while remaining:
        number=remaining.pop(0)
        folder=album/f'{number:02}'
        if args.follow and (folder/'mix.json').exists():continue
        if args.follow and not (folder/'raw.wav').exists():
            remaining.append(number)
            time.sleep(2)
            continue
        print('MIX',number,flush=True)
        mix(number,args.mp3)

