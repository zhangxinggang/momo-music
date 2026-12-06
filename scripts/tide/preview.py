"""Build a comparison reel from the first chorus of every finished mix."""
import os
import json
from pathlib import Path
from xml.etree import ElementTree
import numpy as np
import soundfile as sf

root = Path(os.environ.get("MOMO_ALBUM","outputs/tide"))
rate = 24000
clips = []
cues = []
for i in range(1, 21):
    folder = root / f"{i:02}"
    work = json.loads((folder / "studio.json").read_bytes())
    score = ElementTree.parse(folder / "主旋律.musicxml")
    assert score.findtext("work/work-title") == work["title"]
    text = "".join(t.text for t in score.findall(".//lyric/text") if t.text)
    assert "".join(text.split()) == "".join(work["mood"]["lyricDraft"].split()), work["title"]
    chorus = next(s for s in work["sections"] if s["role"] == "chorus")
    start = round(chorus["start"] * 60 * rate / work["bpm"])
    x, sr = sf.read(folder / "完整混音.wav", start=start, frames=8*rate, dtype="float32")
    assert sr == rate and x.shape == (8*rate, 2)
    x *= min(.93 / np.max(abs(x)), .15 / np.sqrt(np.mean(x*x)))
    x[:1200] *= np.linspace(0, 1, 1200)[:, None]
    x[-9600:] *= np.linspace(1, 0, 9600)[:, None]
    clips.append(x)
    minute, second = divmod((i-1)*8, 60)
    cues.append(f'[{minute:02}:{second:02}.00]{i:02}  {work["title"]} · {work["vocal"]["voiceName"]}')
sf.write(root / "20首副歌试听.wav", np.concatenate(clips), rate, subtype="PCM_16")
(root / "20首副歌试听.lrc").write_bytes(("\n".join(cues)+"\n").encode("utf8"))
print("Verified lyrics in", len(clips), "scores. Preview duration", len(clips)*8, "s.")
