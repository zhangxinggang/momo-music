"""Verify that the deliverables and the ten saved desktop works agree."""
import hashlib
import json
import math
import os
from pathlib import Path
import sqlite3
import statistics
import struct
import wave
from xml.etree import ElementTree as ET

root = Path(__file__).resolve().parents[2]
album = root / "outputs/2026-12-12"
db_path = Path(os.environ["APPDATA"]) / "studio.momo.music/studio.sqlite3"
db = sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True)
takes = Path(os.environ["LOCALAPPDATA"]) / "studio.momo.music/singing/takes"

def read(path):
    return json.loads(path.read_text(encoding="utf8"))

def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def verify(folder):
    work = read(folder / "work.json")
    audit = read(folder / "audit.json")
    comparison = read(folder / "comparison.json")
    assert comparison["all_pass"] and all(audit["checks"].values()), folder
    sections = work["mood"]["lyricDraft"].split("\n\n")
    assert len(sections) == 4 and sections[1] == sections[3] and sections[0] != sections[2]
    chart = read(album / "references.json")
    tempos = [t["bpm"] for t in chart["tracks"]]
    lo, _, hi = chart["han_sample"]["quartiles_of_track_median_chars"]
    line_length = statistics.median(map(len, work["mood"]["lyricDraft"].split()))
    onsets = [line["start"] for line in audit["lines"]]
    phrase_beats = statistics.median(b-a for a,b in zip(onsets,onsets[1:])) * work["bpm"] / 60
    assert min(tempos) <= work["bpm"] <= max(tempos) and lo <= line_length <= hi
    assert abs(phrase_beats - 8) <= .5, (folder,phrase_beats)
    lyrics = (folder / "歌词.txt").read_text(encoding="utf8").rstrip()
    assert lyrics == work["title"] + "\n\n" + work["mood"]["lyricDraft"]
    row = db.execute("select data from works where id=?", (work["id"],)).fetchone()
    assert row, work["id"]
    saved = json.loads(row[0])
    assert math.isclose(saved["bpm"], work["bpm"], rel_tol=1e-14)
    for key in ("id", "title", "words", "notes", "sections", "vocal"):
        assert saved[key] == work[key], (folder, key)
    assert saved["mood"]["lyricDraft"] == work["mood"]["lyricDraft"]
    native = takes / work["id"] / (work["vocal"]["id"] + ".wav")
    voice_hash = digest(folder / "vocal.wav")
    assert digest(native) == voice_hash
    assert digest(folder / comparison["selection"] / "vocal.wav") == voice_hash
    for name, channels in [("vocal.wav",1), ("song.wav",2)]:
        with wave.open(str(folder / name)) as recording:
            assert recording.getnchannels() == channels
            assert abs(recording.getnframes()/recording.getframerate() - audit["duration"]) < .001
    xml = ET.parse(folder / "vocal.musicxml")
    measures = xml.findall(".//measure")
    assert len(measures) == work["bars"]
    for m in measures:
        assert sum(int(n.text) for n in m.findall("./note/duration")) == 1920
        assert all(n.find("type") is not None for n in m.findall("./note"))
    assert "".join(n.text for n in xml.findall(".//lyric/text")) == "".join(work["mood"]["lyricDraft"].split())
    assert (folder / "带词五线谱.svg").stat().st_size > 1000
    ET.parse(folder / "带词五线谱.svg")
    midi = (folder / "vocal.mid").read_bytes()
    assert midi[:4] == b"MThd" and struct.unpack(">H",midi[12:14])[0] == 480
    assert midi.count(b"MTrk") == struct.unpack(">H",midi[10:12])[0]
    return {"title":work["title"], "seconds":audit["duration"], "take":work["vocal"]["id"],
            "median_characters_per_line":line_length, "median_beats_between_lines":round(phrase_beats,2),
            "vocal_sha256":voice_hash, "mix_sha256":digest(folder/"song.wav")}

if __name__ == "__main__":
    tracks = [verify(album / f"{n:02}") for n in range(1,11)]
    for key in ("title", "take", "mix_sha256", "vocal_sha256"):
        assert len({r[key] for r in tracks}) == 10
    (album/"delivery.json").write_text(json.dumps(tracks,ensure_ascii=False,indent=2),encoding="utf8")
    print("Verified ten saved projects, vocal takes, stereo mixes, lyric sheets, MIDI and complete engraved scores.")
