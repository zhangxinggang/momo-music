"""A lower diatonic third for the returning chorus, in the original timebase."""
import json
import sys
from pathlib import Path

folder = Path(sys.argv[1])
data = json.loads((folder/'qixuan.json').read_bytes())
scale = [62+v+12*i for i in (-1,0,1,2) for v in (0,2,4,5,7,9,11)]
parts = []
for line in data["segments"]:
    if line["section"] != "chorus" or line["time"][0] < 76000:
        continue
    line["note_pitch"] = " ".join(str(scale[scale.index(int(p))-2]) if int(p) else "0"
                                 for p in line["note_pitch"].split())
    parts.append(line)
data["segments"] = parts
data["options"].update(steps=10,seed=2121)
(folder/"sing-back.json").write_text(json.dumps(data),encoding="utf8")
print(len(parts),"harmony segments")
