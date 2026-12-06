from cast import *
import time
e=session("tone_encoder.onnx")
model=session("tone_converter.onnx")
for i,file in [(74,"male"),(2,"female"),(21,"male"),(20,"female")]:
    x,s=sf.read("apps/desktop/src/assets/voice-demos/"+file+".wav")
    if x.ndim>1:x=x.mean(axis=1)
    x=resample_poly(x,22050,s)
    a=color(e,x)
    b=np.load(root/f"{i}.npy")
    start=time.time()
    y=convert(model,x,a,b)
    print(i,len(y),np.max(abs(y)),time.time()-start,flush=True)
    sf.write(root/f"demo{i}.wav",y*.8/np.max(abs(y)),22050)
