"""Stereo overdubs for 听见就拍两下. Follow the score's harmony and stop-time breaks."""
import numpy as np
import soundfile as sf
from pathlib import Path
from functools import lru_cache
from scipy.signal import butter, sosfilt

def overdubs(w, sr, length):
    beat=60/w["bpm"]
    rng=np.random.default_rng(176)
    out=np.zeros((length,2),dtype="f")
    def time(d):
        return np.arange(round(d*sr))/sr
    def place(b,x,pan=0):
        i=round(b*beat*sr)
        n=min(len(x),length-i)
        out[i:i+n,0]+=x[:n]*np.sqrt(1-pan)
        out[i:i+n,1]+=x[:n]*np.sqrt(1+pan)
    def noise(t,lo,hi):
        x=sosfilt(butter(2,[lo,hi],fs=sr,btype="bandpass",output="sos"),rng.standard_normal(len(t)))
        return x/np.std(x)
    def freq(p):
        return 440*2**((p-69)/12)
    @lru_cache(None)
    def sample(instrument,key):
        name=("C" if key%12==0 else "F")+str(key//12-1)+".mp3"
        x,rate=sf.read(Path("apps/desktop/dist/samples/gm")/instrument/name,always_2d=True)
        return x.mean(axis=1),rate
    def play(instrument,p,b,d,g,pan,detune=0):
        key=min([12*i+n for i in range(3,8) for n in [0,5]],key=lambda x:abs(p-x))
        x,rate=sample(instrument,key)
        t=time(d*beat)
        pos=t*rate*2**((p+detune-key)/12)
        wave=np.interp(pos,np.arange(len(x)),x,right=0)
        bowed=instrument=="violin"
        fade=np.minimum(1,t/(.14 if bowed else .003))*np.minimum(1,(t[-1]-t)/(.18 if bowed else .07))
        if bowed:
            fade*=.64+.36*np.sin(np.pi*t/t[-1])
        gain=g/max(.012,np.std(wave[:sr//3]))
        place(b,gain*wave*fade,pan)
    tau=2*np.pi
    for bar in range(w["bars"]):
        b=bar*4
        chorus=16<=bar<28 or 44<=bar<56 or 64<=bar<76
        stop=bar in [1,17,25,39,45,53,65,73,79]
        drive=1.18 if 64<=bar<76 else 1 if chorus else .82 if 28<=bar<32 else .6
        degree=w["mood"]["band"]["locks"][str(bar)]
        root=[38,40,42,43,33,35][degree]
        pitches=[[62,66,69,76],[59,64,67,74],[61,66,69,73],
                 [59,62,67,69],[61,64,69,71],[59,62,66,73]][degree]
        # Right-hand acoustic picking answers the electric guitar on the left.
        # Keep both the attack and the end of each string outside the clap rests.
        if 2<=bar<56 or 58<=bar<79:
            pattern=[(0,0),(.5,2),(1.5,1),(2.75,3),(3.5,2)] if bar%2 else [
                (0,0),(.75,1),(1.5,3),(2,2),(3,1),(3.5,2)]
            for j,(pos,n) in enumerate(pattern):
                if stop and pos>=1.5: continue
                at=pos+rng.uniform(.004,.024)
                play("acoustic_guitar_steel",pitches[n],b+at,min(1.32,(1.85 if stop else 4.2)-at),
                     (.0036 if j in (0,2) else .0026)*(.76 if chorus else 1),.56)
        # Bowed pad: independently detuned sides, swell into each downbeat.
        d=beat*(1.85 if stop else 4.3)
        t=time(d)
        env=np.minimum(1,t/.32)*np.minimum(1,(d-t)/.25)
        for j,p in enumerate(pitches):
            for side in [-1,1]:
                phase=tau*freq(p)*(1+side*.002)*t+.18*np.sin(tau*(4.7+.09*j)*t)
                x=np.sin(phase)+.25*np.sin(phase*2)+.1*np.sin(phase*3)
                place(b,x*env*.0028*drive,side*.72)
        # Warm sustained bass under the plucked attacks.
        if 2<=bar<56 or 60<=bar<79:
            t=time(beat*(1.78 if stop else 3.9))
            phase=tau*freq(root)*t
            env=np.minimum(1,t/.035)*np.minimum(1,(t[-1]-t)/.10)*(.79+.21*np.cos(tau*t/(2*beat)))
            place(b,(np.sin(phase)+.22*np.sin(2*phase))*env*.018*drive)
        if 28<=bar<32 or 60<=bar<64 or 2<=bar<4:
            for j,offset in enumerate([.5,1.5,2.75,3.5]):
                if stop and j>0: continue
                t=time(.54)
                phase=tau*freq(pitches[[1,3,2,1][j]]+12)*t
                place(b+offset,.006*drive*np.sin(phase+.7*np.exp(-15*t)*np.sin(phase*2))*
                      np.exp(-9*t)*np.minimum(1,t/.006),.66 if j%2 else -.66)
        if 4<=bar<56 or 60<=bar<76:
            for k in ([0] if stop else [0,1.5,2,3.5] if chorus and bar%2 else [0,2]):
                t=time(.38)
                x=np.sin(tau*(55*t+1.75*(1-np.exp(-56*t))))+.12*noise(t,1500,4500)*np.exp(-95*t)
                place(b+k,x*np.exp(-12*t)*.058*drive*(.63 if k%1 else 1))
            if bar>=8:
                for k in ([1] if stop else [1,3]):
                    t=time(.28)
                    x=.55*np.sin(tau*191*t)*np.exp(-28*t)+.42*noise(t,840,5800)*np.exp(-19*t)
                    place(b+k+.008,.018*drive*x)
        if bar in [15,43,63]:
            t=time(4*beat)
            for side in [-1,1]:
                place(b,noise(t,1800,7200)*.004*(t/t[-1])**3,side*.75)
    # Short, independently bowed lines. Keep the first refrain sparse and
    # reserve the higher answering line for the final return.
    for b in [176,256]:
        for pos,p,d in [(8,69,3.2),(11,73,1.25),(12,74,2.25),(14,71,2.2),
                        (16,67,3.1),(19,71,1.2),(20,69,2.4),(22,66,2.1),
                        (24,64,2.4),(26,67,2.25),(28,69,3.45),
                        (40,67,2.2),(42,71,2.12),(44,69,3.9)]:
            play("violin",p,b+pos,d,.0027 if b==176 else .0037,-.52,-.042)
        if b==256:
            for pos,p,d in [(8,76,2.25),(10,73,2.12),(12,74,3.7),(16,71,2.4),
                            (18,74,2.2),(20,73,1.8),(21.75,71,2.1),
                            (24,67,2.3),(26,71,2.25),(28,73,3.2),
                            (40,74,1.6),(41.5,76,2.7),(44,78,3.9)]:
                play("violin",p,b+pos+.018,d,.0028,.63,.036)
    return out
