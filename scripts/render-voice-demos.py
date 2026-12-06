"""Render the built-in eight-second listening examples with the release singer runtime."""
import argparse,json,subprocess,wave,tempfile
from pathlib import Path
parser=argparse.ArgumentParser()
parser.add_argument("--engine-dir",type=Path,required=True)
parser.add_argument("--ffmpeg",required=True)
parser.add_argument("--voices",nargs="+",choices=sorted(f.stem for f in (Path(__file__).resolve().parents[1]/"apps/desktop/src-tauri/assets/singing").glob("*.wav")),default=["female","male","velvet","glass","honey","mist","amber","youth","husk"])
args=parser.parse_args()
engine=args.engine_dir.resolve(); ffmpeg=args.ffmpeg; voices=args.voices
root=Path(__file__).resolve().parents[1]; dest=root/'apps/desktop/src/assets/voice-demos'; dest.mkdir(parents=True,exist_ok=True)
ref=root/'apps/desktop/src-tauri/assets/singing'
meta=json.loads((root/"apps/desktop/src/assets/voice-demo-score.json").read_text(encoding="utf8"))
with tempfile.TemporaryDirectory() as tmp:
 d=Path(tmp)
 for name in voices:
  # This particular listening example is written at C4–G4. Keep the backing key.
  target=meta
  if name in {"male","youth","husk"}:
   target=[dict(line,note_pitch=" ".join(str(int(p)-12 if int(p) else 0) for p in line["note_pitch"].split())) for line in meta]
  (d/'target.json').write_text(json.dumps(target))
  j=json.loads((ref/(name+'.json')).read_text(encoding='utf-8-sig')); a,b=j[0]['time'];j[0]['time']=[0,b-a];(d/'ref.json').write_text(json.dumps(j))
  with wave.open(str(ref/(name+'.wav'))) as r, wave.open(str(d/'ref.wav'),'wb') as w:
   w.setparams(r.getparams());r.setpos(int(a*r.getframerate()/1000));w.writeframes(r.readframes(int((b-a)*r.getframerate()/1000)))
  args=[str(engine/'audiocpp_cli.exe'),'--threads','8','--task','gen','--family','soulx_singer','--backend','cpu','--model',str(engine/'soulx-singer-q8_0.gguf'),'--voice-ref',str(d/'ref.wav'),'--out',str(d/'out.wav')]
  for opt in [f'reference_metadata_file={d/"ref.json"}',f'target_metadata_file={d/"target.json"}','control=score','num_steps=8','guidance_scale=1.5','seed=2026']:args+=['--request-option',opt]
  subprocess.run(args,check=True)
  subprocess.run([ffmpeg,'-y','-loglevel','error','-i',str(d/'out.wav'),'-af','highpass=f=65,lowpass=f=10000,loudnorm=I=-18:TP=-2:LRA=7,afade=t=out:st=7.65:d=0.35','-t','8','-ar','24000',str(dest/(name+'.wav'))],check=True)
