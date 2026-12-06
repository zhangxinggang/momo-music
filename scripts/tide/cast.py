"""Prepare distinct synthetic timbres from AISHELL-3 VITS and OpenVoice v2."""
import numpy as np
from pathlib import Path
from scipy.signal import resample_poly, find_peaks
import onnxruntime as ort
import soundfile as sf
root=Path('.build/voicecast')
def session(file):
    opt=ort.SessionOptions()
    opt.intra_op_num_threads=3
    opt.add_session_config_entry("session.intra_op.allow_spinning","0")
    return ort.InferenceSession(str(root/file),opt,providers=["CPUExecutionProvider"])
def spec(x):
    frames=np.lib.stride_tricks.sliding_window_view(np.pad(x,384,mode='reflect'),1024)[::256]
    return np.sqrt(np.abs(np.fft.rfft(frames*np.hanning(1025)[:-1]))**2+1e-6).astype('f')[None]
def color(model,x):
    return model.run(None,{'spec_t':spec(x)})[0]
def reference(model,i):
    tok={s.split()[0]:int(s.split()[1]) for s in (root/'tokens.txt').read_text('utf8').splitlines() if len(s.split())==2}
    parts=['sil']
    for phrase in ['请你听我唱一首歌','把夜空留给星星','让每一个明天都能自由呼吸']:
        for c in phrase:parts+=lex[c]
        parts[-1]='#3'
    parts+=['sil','eos']
    ids=[tok[s] for s in parts]
    return model.run(None,dict(x=[ids],x_length=[len(ids)],sid=[i],noise_scale=[.45],noise_scale_w=[.3],length_scale=[1.]))[0].ravel()
def pitch(x):
    fs=[]
    for t in range(0,len(x)-400,160):
        a=x[t:t+400]
        c=np.correlate(a,a,'full')[399:]
        k=find_peaks(c)[0]
        k=k[(k>21)&(k<110)]
        if len(k) and c[0]>.05 and max(c[k])>.46*c[0]:fs.append(8000/k[np.argmax(c[k])])
    return np.median(fs)
def convert(model,x,source,target):
    s=spec(x).transpose(0,2,1)
    return model.run(None,dict(spec=s,lengths=[s.shape[2]],source=source,target=target,tau=[.05]))[0].ravel()
if __name__=='__main__':
    ort.set_seed(581)
    lex={s.split()[0]:s.split()[1:] for s in (root/'lexicon.txt').read_text('utf8').splitlines() if s}
    m=session('vits-aishell3.int8.onnx')
    e=session('tone_encoder.onnx')
    for i in range(75):
        x=reference(m,i)
        p=pitch(x)
        y=resample_poly(x,441,160)
        sf.write(root/f'{i}.wav',y,22050)
        np.save(root/f'{i}.npy',color(e,y))
        print(i,round(p),len(y),flush=True)
