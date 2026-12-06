"""Prepare 30 desktop projects. Only --publish installs takes and adds library rows.

python scripts/afterhours/publish.py           # preflight and write studio.json
python scripts/afterhours/publish.py --publish # preflight, install, reopen and verify
python scripts/afterhours/publish.py --verify  # read-only comparison against sources
"""
import argparse
import hashlib
import json
import os
import sqlite3
import uuid
import wave
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory


ALBUM = Path(__file__).resolve().parents[2] / "outputs/afterhours"
LIBRARY = """SELECT id,title,data FROM works WHERE json_extract(data,'$.midi') IS NULL
             ORDER BY updated DESC,rowid DESC"""


def require(ok, detail):
    if not ok:
        raise ValueError(detail)


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check_score(work, segments, number):
    """Check the same keys, bounds and IDs used by the studio and native singer."""
    require(str(uuid.UUID(work["id"])) == work["id"], "invalid work UUID")
    require(work["version"] == 1 and work.get("midi") is None and work["title"].strip(), "invalid project")
    mood = work["mood"]
    require(mood["snapshot"]["lyricSource"] == mood["lyricDraft"], "stale lyric snapshot")
    if mood["drawMode"] == "state":
        require(json.loads(mood["snapshot"]["inputSignature"])[0] == mood["curve"],
                "stale state curve")
    wave_mode = number > 15
    require(mood["drawMode"] == ("waveform" if wave_mode else "state"), "wrong drawing mode")
    points = mood["waveform" if wave_mode else "curve"]
    require(len(points) >= 2 and all(0 <= p["x"] <= 1 and 0 <= p["y"] <= 1 for p in points)
            and all(a["x"] < b["x"] for a, b in zip(points, points[1:])), "invalid curve")
    if wave_mode:
        require(mood["snapshot"]["waveform"] == points, "stale waveform")
    else:
        require(mood["snapshot"]["timeline"] and mood["categories"] and mood["bands"], "missing mood")
    beats = 4 * work["bars"]
    ms = work["vocal"]["durationMs"]
    require(type(ms) is int and 1000 <= ms <= 600_000 and work["vocal"]["voiceName"].strip()
            and abs(beats * 60_000 / work["bpm"] - ms) <= .501, "score duration or singer")
    sections = work["sections"]
    require(sections[0]["start"] == 0 and sections[-1]["end"] == beats
            and all(a["end"] == b["start"] for a, b in zip(sections, sections[1:])), "section gaps")
    tracks = {track["id"] for track in work["tracks"]}
    notes = {note["id"]: note for note in work["notes"]}
    require(len(notes) == len(work["notes"]) and all(n["track"] in tracks for n in notes.values()),
            "invalid note ID or instrument")
    events = work["arrangement"]["events"]
    require({e["part"] for e in events} == {"bass", "chords", "strings", "drums"}, "incomplete backing")
    for n in work["notes"] + events:
        require(0 <= n["beat"] < n["beat"] + n["length"] <= beats + .001
                and 0 < n["pitch"] <= 127 and n["velocity"] > 0, "invalid note")
    words = work["words"]
    require(words and "".join(w["text"] for w in words) == mood["lyricDraft"].replace("\n\n", "\n"),
            "lyric draft differs from score")
    sung = [notes[nid] for w in words for nid in w["notes"]]
    require(all(a["beat"] < b["beat"] for a, b in zip(sung, sung[1:])), "unordered lyric notes")
    require(1 <= len(segments) <= 600, "missing or excessive singing segments")
    syllables, previous = [], 0
    for segment in segments:
        start, end = segment["time"]
        require(type(start) is type(end) is int and previous <= start < end <= ms, "invalid phrase bounds")
        t, previous = start, end
        fields = ("note_type", "text", "note_pitch", "duration", "phoneme")
        for kind, text, pitch, duration, phone in zip(*(segment[k].split() for k in fields), strict=True):
            step = round(float(duration) * 1000)
            require(step > 0 and kind in {"1", "2", "3"} and phone, "invalid syllable")
            if kind == "2":
                syllables.append((t, text, int(pitch)))
            t += step
        require(t == end, "phrase timing mismatch")
    for word, (onset, text, pitch) in zip(words, syllables, strict=True):
        first = notes[word["notes"][0]]
        # singingSegments rounds note onsets to the nearest 20 ms frame.
        require(word["text"].strip() == text and first["pitch"] == pitch
                and abs(first["beat"] * 60_000 / work["bpm"] - onset) <= 10.001,
                "singing does not match score")


def check_audio(path, ms, segments, master):
    """load_singing reads a complete RIFF file into one binary IPC response."""
    size = path.stat().st_size
    with path.open("rb") as stream:
        head = stream.read(12)
    require(head[:4] == b"RIFF" and head[8:] == b"WAVE"
            and int.from_bytes(head[4:8], "little") + 8 == size, f"{path}: bad RIFF length")
    with wave.open(str(path), "rb") as audio:
        rate, channels, frames = audio.getframerate(), audio.getnchannels(), audio.getnframes()
        require((rate == 44100 and channels == 2) if master else (rate == 24000 and channels in (1, 2)),
                f"{path}: incompatible format")
        require(audio.getsampwidth() == 2 and audio.getcomptype() == "NONE"
                and abs(1000 * frames / rate - ms) <= 2, f"{path}: expected full-length PCM16")
        # No embedded cover art or unrelated large chunks in binary take files.
        require(44 <= size - frames * channels * 2 <= 65536, f"{path}: unexpected WAV payload")
        audio.setpos(frames - 1)
        require(len(audio.readframes(1)) == channels * 2, f"{path}: truncated PCM")
        for segment in segments:
            start, end = (round(t * rate / 1000) for t in segment["time"])
            audio.setpos(start)
            pcm = memoryview(audio.readframes(end - start)).cast("h")
            # Meter each channel independently at about 1 kHz, including quieter phrases.
            for ch in range(channels):
                samples = pcm[ch::channels * (rate // 1000)]
                require(len(samples) and sum(x * x for x in samples) > len(samples) * 100,
                        f"{path}: silent channel {ch + 1} at {segment['time'][0]} ms")
    return digest(path)


def prepare(album, verify):
    works, files = [], {}
    for number in range(1, 31):
        folder = album / f"{number:02}"
        try:
            w = read(folder / "work.json")
            segs = read(folder / "segments.json")
            check_score(w, segs, number)
            for key, name in (("id", "vocal.wav"), ("masterId", "master.wav")):
                src = folder / name
                sha = check_audio(src, w["vocal"]["durationMs"], segs, key == "masterId")
                w["vocal"][key] = sha[:16]
                files[Path(w["id"]) / (sha[:16] + ".wav")] = (src, sha)
            works.append(w)
        except Exception as exc:
            raise ValueError(f"Track {number:02}: {exc}") from exc
    for key in ("id", "title"):
        require(len({w[key] for w in works}) == 30, f"duplicate {key}")
    require(len(files) == len({sha for _, sha in files.values()}) == 60, "duplicate audio")
    for number, work in enumerate(works, 1):
        output = album / f"{number:02}" / "studio.json"
        if not verify:
            data = json.dumps(work, ensure_ascii=False, allow_nan=False)
            with TemporaryDirectory(dir=output.parent) as temp:
                pending = Path(temp) / output.name
                pending.write_text(data, encoding="utf-8")
                pending.replace(output)
        require(read(output) == work, f"{output}: stale desktop project")
    return works, files


def check_rows(conn, works):
    """Return False only for a completely new album. Never replace edits or restore partial deletions."""
    ids = [w["id"] for w in works]
    existing = {row[0] for row in conn.execute("SELECT id FROM works")}
    if existing.isdisjoint(ids):
        return False
    rows = [row for row in conn.execute(LIBRARY) if row[0] in ids]
    require([row[0] for row in rows] == ids, "album partially present or reordered, preserving user records")
    for (_, title, data), work in zip(rows, works, strict=True):
        require(title == work["title"] and json.loads(data) == work, "stored project differs, preserving edits")
    return True


def verify_library(db, takes, works, files):
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=15)) as conn:
        conn.execute("BEGIN")
        require(check_rows(conn, works), "album missing from desktop library")
        require(conn.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "library integrity")
    for relative, (_, sha) in files.items():
        require(digest(takes / relative) == sha, f"stored audio differs: {relative}")


def publish(db, takes, works, files):
    import shutil

    require(takes.is_dir(), "desktop singing directory missing")
    with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True, timeout=15)) as conn:
        if check_rows(conn, works):
            return
        # Stage and hash on the destination volume before taking the SQLite write lock.
        with TemporaryDirectory(dir=takes) as temp:
            staged = {}
            for relative, (src, sha) in files.items():
                target = takes / relative
                require(target.parent.resolve() == target.parent and not target.is_symlink(), "unexpected take link")
                if target.exists():
                    require(digest(target) == sha, f"existing file conflict: {relative}")
                    continue
                pending = Path(temp) / sha
                shutil.copyfile(src, pending)
                require(digest(pending) == sha, f"audio changed during staging: {src}")
                staged[target] = pending
            linked = []
            try:
                with conn:
                    conn.execute("BEGIN IMMEDIATE")
                    require(not check_rows(conn, works), "concurrent album insert")
                    for target, pending in staged.items():
                        target.parent.mkdir(exist_ok=True)
                        # Atomic create-only installation. Never replace an existing take.
                        os.link(pending, target)
                        linked.append(target)
                    stamp = conn.execute("SELECT unixepoch()").fetchone()[0]
                    conn.executemany("INSERT INTO works(id,title,data,updated) VALUES(?,?,?,?)",
                                     [(w["id"], w["title"], json.dumps(w, ensure_ascii=False), stamp)
                                      for w in reversed(works)])
                    require(conn.total_changes == len(works) and check_rows(conn, works), "insert count or order")
            except BaseException:
                for target in linked:
                    if target.exists() and target.samefile(staged[target]):
                        target.unlink()
                raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--publish", action="store_true", help="add new works, then verify saved copies")
    mode.add_argument("--verify", action="store_true", help="read-only comparison with installed works")
    args = parser.parse_args()
    works, files = prepare(ALBUM, args.verify)
    print("Prepared 15 mood and 15 waveform scores. Largest WAV:", max(p.stat().st_size for p, _ in files.values()))
    if args.publish or args.verify:
        db = Path(os.environ["APPDATA"]) / "studio.momo.music/studio.sqlite3"
        takes = Path(os.environ["LOCALAPPDATA"]) / "studio.momo.music/singing/takes"
        if args.publish:
            publish(db, takes, works, files)
        verify_library(db, takes, works, files)
        print("Verified all 30 desktop projects, 30 vocal tracks and 30 stereo masters.")


if __name__ == "__main__":
    main()
