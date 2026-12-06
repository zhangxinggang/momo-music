"""Read-only, independent audit of the Afterhours MIDI, MusicXML and LRC exports.

Run with python scripts/afterhours/verify-scores.py. No exporter or external parser
is invoked. The studio project and the original section lyrics are the references.
"""
from collections import Counter
from io import BytesIO
import json
from math import floor
from pathlib import Path
import re
import struct
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[2]
ALBUM = ROOT / "outputs/afterhours"
PPQ = 480
BAR = 4 * PPQ
GM = {
    "acoustic_grand_piano": 0, "bright_acoustic_piano": 1, "electric_grand_piano": 2,
    "electric_piano_1": 4, "electric_piano_2": 5, "celesta": 8, "music_box": 10,
    "vibraphone": 11, "harmonica": 22, "acoustic_guitar_nylon": 24, "acoustic_guitar_steel": 25,
    "electric_guitar_jazz": 26, "electric_guitar_clean": 27, "violin": 40, "orchestral_harp": 46,
}


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def compare(got, expected, label):
    check(len(got) == len(expected), f"{label}: count {len(got)} != {len(expected)}")
    for i, (a, b) in enumerate(zip(got, expected), 1):
        check(a == b, f"{label} #{i}: {a!r} != {b!r}")


def nearest(x):
    return floor(x + .5)


def ticks(n):
    return nearest(n["beat"] * PPQ), nearest((n["beat"] + n["length"]) * PPQ)


def form(folder, work, source):
    """Expand original lyric stanzas through the production order, including the final response."""
    header, *stanzas = source.splitlines()
    number, title, _, tempo, key, *_ = header.split()
    plan = json.loads((folder / "production.json").read_bytes())
    check(number == folder.name == plan["id"] and title == work["title"], "song identity")
    check(int(tempo) == work["bpm"] and work["key"] == key.rstrip("m") +
          (" 小调" if key.endswith("m") else " 大调"), "tempo or key")
    check(work["mood"]["drawMode"] == ("state" if int(number) <= 15 else "waveform"), "drawing mode")
    a, p, h, d, b, tail = [s.split("|") for s in stanzas]
    groups = dict(A=a, P=p, H=h, D=d, B=b, C=h[:2], F=h[:2] + tail)
    roles = dict(i="intro", o="outro", g="bridge", A="verse", D="verse", P="bridge",
                 B="bridge", C="chorus", H="chorus", F="chorus")
    phrase = work["mood"]["snapshot"]["pop"]["phrase"]
    labels, blocks, lines, sections = plan["order"], [], [], []
    beat = 0
    for label in labels:
        start = beat
        if label in groups:
            blocks.append("\n".join(groups[label]))
            for text in groups[label]:
                lines.append((beat, text))
                beat += phrase
        else:
            check(re.fullmatch(r"[igo][1-9]\d*", label), f"unknown section {label}")
            beat += int(label[1:]) * 4
        sections.append(dict(start=start, end=beat, role=roles[label[0]]))
    check(labels.count("H") == 2 and labels[-2] == "F" and beat == work["bars"] * 4, "form length")
    compare(work["sections"], sections, "section boundaries")
    text = "\n\n".join(blocks)
    check(text == work["mood"]["lyricDraft"], "lyric draft")
    check((folder / "lyrics.txt").read_text("utf8").strip() == f"《{title}》\n\n{text}", "lyric sheet")
    by_id = {n["id"]: n for n in work["notes"]}
    check(len(by_id) == len(work["notes"]), "duplicate note IDs")
    syllables, sung, line_cues, used = [], [], [], set()
    line = ""
    for word in work["words"]:
        lyric = word["text"]
        check(word["notes"] and len(lyric.strip()) == 1, "missing vocal note or character")
        begin, target = lines[len(line_cues)]
        first = by_id[word["notes"][0]]["beat"]
        if not line:
            at = first * 60 / work["bpm"]
        line += lyric.strip()
        syllables.append((nearest(first * PPQ), lyric))
        for j, key in enumerate(word["notes"]):
            note = by_id[key]
            left, right = ticks(note)
            check(key not in used and (not sung or sung[-1][1] <= left)
                  and begin * PPQ <= left < right <= (begin + phrase) * PPQ, f"vocal timing {key}")
            used.add(key)
            sung.append((left, right, note["pitch"], "" if j else lyric.strip()))
        if lyric.endswith("\n") or word is work["words"][-1]:
            check(line == target, f"line {len(line_cues) + 1}: {line} != {target}")
            line_cues.append((at, line))
            line = ""
    compare(line_cues, [(c["at"], c["text"]) for c in plan["cues"]], "production line cues")
    check(len(line_cues) == len(lines), "missing lyric lines")
    # The full hooks must return intact. The final hook changes its last two lines.
    hooks = [[(a - sec["start"] * PPQ, b - a, pitch, lyric) for a, b, pitch, lyric in sung
              if sec["start"] * PPQ <= a < sec["end"] * PPQ]
             for label, sec in zip(labels, sections) if label == "H"]
    compare(hooks[0], hooks[1], "repeated chorus")
    lrc = (folder / "lyrics.lrc").read_text("utf8").splitlines()
    check(lrc[0] == f"[ti:{title}]", "LRC title")
    actual = []
    for row in lrc[1:]:
        match = re.fullmatch(r"\[(\d+):([0-5]\d)\.(\d{3})\](.+)", row)
        check(match, f"malformed LRC line {row}")
        m, s, ms, lyric = match.groups()
        actual.append((int(m) * 60000 + int(s) * 1000 + int(ms), lyric))
    compare(actual, [(nearest(at * 1000), lyric) for at, lyric in line_cues], "LRC timing/text")
    return sung, syllables, len(lines)


def vlq(stream):
    value = 0
    for _ in range(4):
        b = stream.read(1)[0]
        value = value * 128 + (b & 127)
        if b < 128:
            return value
    raise ValueError("invalid MIDI variable-length value")


def midi_track(stream):
    """Parse absolute ticks and pair note-on/off messages, including running status."""
    tag, size = struct.unpack(">4sI", stream.read(8))
    data = stream.read(size)
    check(tag == b"MTrk" and len(data) == size, "truncated MIDI track")
    src, events, notes, active = BytesIO(data), [], [], {}
    t, running = 0, None
    while src.tell() < size:
        t += vlq(src)
        status = src.read(1)[0]
        if status == 255:
            running = None
            kind = src.read(1)[0]
            length = vlq(src)
            payload = src.read(length)
            check(len(payload) == length, "truncated MIDI meta event")
            if kind == 47:
                check(not payload and src.tell() == size and not active, "MIDI EOT or hanging notes")
                return events, sorted(notes), t
            if kind == 81:
                check(length == 3, "MIDI tempo encoding")
                events.append((t, "tempo", int.from_bytes(payload, "big")))
            else:
                events.append((t, {3: "title", 5: "lyric"}[kind], payload.decode("utf8")))
            continue
        if status < 128:
            check(running is not None, "MIDI running status missing")
            src.seek(-1, 1)
            status = running
        running = status
        kind, channel = status >> 4, status & 15
        a = src.read(1)[0]
        b = 0 if kind == 12 else src.read(1)[0]
        check(a < 128 and b < 128, "invalid MIDI data byte")
        key = channel, a
        if kind == 12:
            events.append((t, "program", channel, a))
        elif kind == 11:
            events.append((t, "control", channel, a, b))
        elif kind == 9 and b:
            check(key not in active, f"overlapping MIDI note {key} at {t}")
            active[key] = (t, b)
        elif kind in (8, 9):
            check(key in active, f"unpaired MIDI note-off {key} at {t}")
            start, velocity = active.pop(key)
            check(t > start, "non-positive MIDI note")
            notes.append((start, t, a, velocity, channel))
        else:
            raise ValueError(f"unexpected MIDI status {status:#x}")
    raise ValueError("missing MIDI EOT")


def midi(data, work, syllables):
    src = BytesIO(data)
    header = struct.unpack(">4sIHHH", src.read(14))
    check(header == (b"MThd", 6, 1, 6, PPQ), f"MIDI header {header}")
    duration = work["bars"] * BAR
    events, notes, end = midi_track(src)
    tempo = nearest(60_000_000 / work["bpm"])
    compare(events, [(0, "title", work["title"]), (0, "tempo", tempo)]
            + [(t, "lyric", lyric) for t, lyric in syllables], "MIDI metadata and timed syllables")
    check(not notes and end == duration, "MIDI conductor length")
    band = work["mood"]["band"]
    lead, = work["tracks"]
    check(all(n["track"] == lead["id"] for n in work["notes"]), "unknown melody track")
    expected = [(None, lead["name"], 0, GM[work["mood"]["instrument"]]),
                ("drums", "架子鼓", 9, 0), ("bass", "贝斯", 11, 32),
                ("chords", "和弦", 12, GM[band["sounds"]["chords"]]),
                ("strings", "弦乐", 13, GM[band["sounds"]["strings"]])]
    total = 0
    for part, title, channel, program in expected:
        meta, actual, eot = midi_track(src)
        controls = [(0, "title", title), (0, "program", channel, program)]
        if part:
            mix = band["mix"][part]
            controls += [(0, "control", channel, 7, nearest(mix["level"] * 1.27)),
                         (0, "control", channel, 10, nearest((mix["pan"] + 100) * .635))]
        compare(meta, controls, f"MIDI {title} program/controls")
        source = [n for n in work["arrangement"]["events"] if n["part"] == part] if part else work["notes"]
        target = sorted((*ticks(n), n["pitch"], max(1, nearest(n["velocity"] * 127)), channel) for n in source)
        compare(actual, target, f"MIDI {title} ticks/pitch/velocity/channel")
        check(actual and eot == (duration if part else max(n[1] for n in actual)), f"MIDI {title} length")
        total += len(actual)
    check(not src.read(1) and total == len(work["notes"]) + len(work["arrangement"]["events"]),
          "extra MIDI tracks or missing arrangement events")
    return total


def musicxml(data, work, sung):
    root = ET.fromstring(data)
    check(root.tag == "score-partwise" and root.findtext("work/work-title") == work["title"], "XML title")
    definition, = root.findall("part-list/score-part")
    part, = root.findall("part")
    check(definition.get("id") == part.get("id") and definition.findtext("part-name") == "Vocal", "XML part")
    measures = part.findall("measure")
    check(len(measures) == work["bars"], "XML measure count")
    attr, = part.findall("measure/attributes")
    metronome, = part.findall(".//metronome")
    sound, = part.findall(".//sound")
    check(int(attr.findtext("divisions")) == PPQ and attr.findtext("time/beats") == "4"
          and attr.findtext("time/beat-type") == "4", "XML meter")
    check(metronome.findtext("beat-unit") == "quarter" and
          float(metronome.findtext("per-minute")) == float(sound.get("tempo")) == work["bpm"], "XML tempo")
    figures = dict(zip(("whole", "half", "quarter", "eighth", "16th", "32nd", "64th"),
                       (1920, 960, 480, 240, 120, 60, 30)))
    actual, tied, t = [], False, 0
    stats = Counter()
    for i, measure in enumerate(measures, 1):
        check(measure.get("number") == str(i) and all(x.tag in {"note", "attributes", "direction"}
              for x in measure), f"XML measure {i} number or unexpected timing instructions")
        for n in measure.findall("note"):
            length = int(n.findtext("duration"))
            check(length > 0 and n.findtext("voice") == "1" and n.find("chord") is None, f"XML note at {t}")
            figure = n.findtext("type")
            if figure:
                check(figures[figure] * (2 - 2 ** -len(n.findall("dot"))) == length, f"XML figure at {t}")
            else:
                stats["duration_only"] += 1  # <type> is optional for off-grid durations.
            ties = [x.get("type") for x in n.findall("tie")]
            check(ties == [x.get("type") for x in n.findall("notations/tied")]
                  and ties in ([], ["start"], ["stop"], ["stop", "start"]) and ("stop" in ties) == tied,
                  f"XML tie at {t}")
            p, lyric = n.find("pitch"), n.findtext("lyric/text")
            extend = n.find("lyric/extend") is not None
            if n.find("rest") is not None:
                check(p is None and not ties and n.find("lyric") is None, f"XML rest at {t}")
                stats["rests"] += 1
            else:
                pitch = 12 * (int(p.findtext("octave")) + 1) + int(p.findtext("alter", "0"))
                pitch += dict(C=0, D=2, E=4, F=5, G=7, A=9, B=11)[p.findtext("step")]
                if tied:
                    a, b, prev, text = actual[-1]
                    check(b == t and prev == pitch and lyric is None and extend == (not text),
                          f"XML tied pitch or lyric at {t}")
                    actual[-1] = (a, t + length, prev, text)
                    stats["ties"] += 1
                else:
                    check(bool(lyric) != extend and len(n.findall("lyric")) == 1, f"XML lyric at {t}")
                    actual.append((t, t + length, pitch, lyric or ""))
                    stats["melismas"] += int(extend)
            tied = "start" in ties
            t += length
        check(t == i * BAR, f"XML measure {i} duration")
    check(not tied, "XML unfinished tie")
    compare(actual, sung, "XML rejoined vocal notes and lyrics")
    return stats


def main():
    sources = re.split(r"\n\s*\n", Path(__file__).with_name("songs.txt").read_text("utf8").strip())
    check(len(sources) == 30, "expected 30 original lyric sheets")
    totals, identities, errors = Counter(), [], []
    for index, source in enumerate(sources, 1):
        folder = ALBUM / f"{index:02}"
        try:
            work = json.loads((folder / "work.json").read_bytes())
            sung, cues, lines = form(folder, work, source)
            count = midi((folder / "score.mid").read_bytes(), work, cues)
            stats = musicxml((folder / "score.musicxml").read_bytes(), work, sung)
            totals.update(stats)
            totals.update(songs=1, tracks=6, midi_notes=count, vocal_notes=len(sung),
                          syllables=len(cues), lines=lines, measures=work["bars"])
            identities.append((work["id"], work["title"], tuple(n[:3] for n in sung)))
            print(f"{index:02} OK  MIDI {count}  XML {len(sung)}  Lyrics {len(cues)}  Lines {lines}")
        except Exception as exc:
            errors.append(f"{index:02} {type(exc).__name__}: {exc}")
    print(dict(totals))
    if errors:
        raise SystemExit("\n".join(errors))
    check(all(len(set(col)) == 30 for col in zip(*identities)), "duplicate ID, title, or whole vocal melody")
    print("PASS: 30 distinct scores. All sources and exports agree.")


if __name__ == "__main__":
    main()
