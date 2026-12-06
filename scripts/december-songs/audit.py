"""Measure complete dry takes, independently from SoulX conditioning metadata."""
import argparse
import json
from pathlib import Path
import re
import itertools
import xml.etree.ElementTree as ET
import numpy as np
import parselmouth
import soundfile as sf
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parents[2]
ALBUM = ROOT/"outputs/2026-12-12"

def acoustic(samples, rate):
    sound = parselmouth.Sound(samples,rate)
    pitch = sound.to_pitch_ac(time_step=.01,pitch_floor=75,pitch_ceiling=680)
    hz = pitch.selected_array["frequency"]
    midi = np.full_like(hz,np.nan)
    voiced = hz>0
    midi[voiced]=69+12*np.log2(hz[voiced]/440)
    differences=abs(np.diff(midi))
    jumps=differences[np.isfinite(differences)]
    size=round(rate*.02)
    windows=samples[:len(samples)//size*size].reshape(-1,size)
    rms=10*np.log10(np.mean(windows**2,axis=1)+1e-12)
    active=rms>max(-60,np.percentile(rms,90)-35)
    stats=dict(voiced_frame_ratio=round(float(voiced.mean()),3),
               pitch_span_semitones=round(float(np.nanpercentile(midi,95)-np.nanpercentile(midi,5)),2),
               adjacent_pitch_step_p90_cents=round(float(np.percentile(jumps,90)*100),1),
               active_dynamics_db=round(float(np.ptp(np.percentile(rms[active],[10,90]))),2),
               sustained_voiced_runs_over_250ms=sum(1 for k,g in itertools.groupby(voiced) if k and len(list(g))>=25),
               clipping_ratio=round(float(np.mean(abs(samples)>=32766/32768)),7))
    return stats,pitch.xs(),midi,rms

def normalized(text):
    return "".join(re.findall(r"[\u3400-\u9fff]",text))
def distance(a,b):
    prev=list(range(len(b)+1))
    for i,x in enumerate(a,1):
        row=[i]
        for j,y in enumerate(b,1):
            row.append(min(prev[j]+1,row[-1]+1,prev[j-1]+int(x!=y)))
        prev=row
    return prev[-1]

def audit(folder, recognizer=None, take="vocal.wav", report="audit.json"):
    work=json.loads((folder/"work.json").read_text(encoding="utf8"))
    recording,rate=sf.read(folder/take)
    assert recording.ndim==1
    stats,times,pitch,rms=acoustic(recording,rate)
    seconds=60/work["bpm"]
    line_groups=[]
    current=[]
    by_id={n["id"]:n for n in work["notes"]}
    for word in work["words"]:
        current.append((word["text"].strip(),by_id[word["notes"][0]]))
        if word["text"].endswith("\n"):
            line_groups.append(current);current=[]
    if current:line_groups.append(current)
    note_errors=[]
    details=[]
    for line in line_groups:
        notes=[n for _,n in line]
        start=notes[0]["beat"]*seconds
        end=(notes[-1]["beat"]+notes[-1]["length"])*seconds
        matched=0
        for note in notes:
            left=note["beat"]*seconds
            length=note["length"]*seconds
            center=pitch[(times>=left+length*.28)&(times<=left+length*.80)]
            center=center[np.isfinite(center)]
            if len(center):
                err=abs(float(np.median(center))-note["pitch"])
                note_errors.append(err)
                if err<=1:matched+=1
        interior=rms[int(np.ceil((start+.09)/.02)):int((end-.09)/.02)]
        quiet=interior < max(-59,np.percentile(rms,90)-43)
        max_gap=max((len(list(group)) for k,group in itertools.groupby(quiet) if k),default=0)*20
        details.append(dict(text="".join(x for x,_ in line),start=round(start,2),end=round(end,2),
                            notes=len(notes),within_one_semitone=matched,max_quiet_ms=max_gap))
    count=sum(l["notes"] for l in details)
    # Score and export alignment are checked independently of the conditioning segments.
    xml=ET.parse(folder/"vocal.musicxml")
    xmllines="".join(x.text or "" for x in xml.findall(".//note/lyric/text"))
    source=work["mood"]["lyricDraft"]
    sections=work["sections"]
    chorus=[s for s in sections if s["role"]=="chorus"]
    def signature(s):
        return [(round(n["beat"]-s["start"],4),n["pitch"],n["length"]) for line in line_groups for _,n in line
                if s["start"]<=n["beat"]<s["end"]]
    stats.update(within_one_semitone=round(sum(l["within_one_semitone"] for l in details)/count,3),
                 median_note_error_cents=round(float(np.median(note_errors))*100,1),
                 max_quiet_within_line_ms=max(l["max_quiet_ms"] for l in details),
                 sung_units=count,notes_with_voiced_centers=len(note_errors))
    flags=dict(lyrics_match_musicxml=normalized(source)==normalized(xmllines),
               chorus_returns=len(chorus)==2 and signature(chorus[0])==signature(chorus[1]),
               distinct_note_lengths=len(set(n["length"] for n in by_id.values()))>=3,
               duration_matches=abs(len(recording)/rate-work["mood"]["durationSeconds"])<.001,
               syllables_follow_score=stats["within_one_semitone"]>=.80,
               interior_silence=stats["max_quiet_within_line_ms"]<=220,
               pitch_continuity=stats["adjacent_pitch_step_p90_cents"]<=90,
               sustained_tones=stats["sustained_voiced_runs_over_250ms"]>=4,
               dynamics=stats["active_dynamics_db"]>=6,clipping=stats["clipping_ratio"]<.0001)
    result=dict(title=work["title"],duration=len(recording)/rate,bpm=round(work["bpm"],2),stats=stats,checks=flags,lines=details)
    if recognizer:
        detected=[]
        for s in sections:
            samples=recording[round(s["start"]*seconds*rate):round(s["end"]*seconds*rate)]
            stream=recognizer.create_stream()
            stream.accept_waveform(16000,resample_poly(samples,2,3).astype(np.float32))
            recognizer.decode_stream(stream)
            detected.append(normalized(stream.result.text))
        target=normalized(source)
        from pypinyin import lazy_pinyin
        actual="".join(detected)
        expected_phones=lazy_pinyin(target)
        result["asr"]={"sections":detected,"char_error_rate":round(distance(target,actual)/len(target),3),
                       "syllable_error_rate":round(distance(expected_phones,lazy_pinyin(actual))/len(expected_phones),3)}
        flags["syllable_recognition"]=result["asr"]["syllable_error_rate"]<=.40
    (folder/report).write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf8")
    print(folder.name,stats,{k:v for k,v in flags.items() if not v},result.get("asr",{}).get("char_error_rate"),flush=True)
    return result

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--asr-dir",type=Path)
    parser.add_argument("--reference",type=Path)
    parser.add_argument("--take",default="vocal.wav")
    parser.add_argument("--output",default="audit.json")
    parser.add_argument("--review",action="store_true")
    parser.add_argument("ids",nargs="*")
    args=parser.parse_args()
    if args.reference:
        samples,rate=sf.read(args.reference)
        stats=acoustic(samples,rate)[0]
        print(stats)
        (ALBUM/"reference-vocal.json").write_text(json.dumps({"seconds":len(samples)/rate,"source":"https://music.apple.com/us/song/1879733040","method":"Apple 试听混音经 MDX-Net Voc_FT 估计人声；10 ms Praat 自相关音高和 20 ms RMS","stats":stats},ensure_ascii=False,indent=2),encoding="utf8")
    recognizer=None
    if args.asr_dir:
        import sherpa_onnx
        recognizer=sherpa_onnx.OfflineRecognizer.from_sense_voice(model=str(args.asr_dir/"model.int8.onnx"),
                          tokens=str(args.asr_dir/"tokens.txt"),language="zh",num_threads=2,use_itn=False)
    for folder in sorted(ALBUM.glob("[0-9][0-9]")):
        take_dir=folder/"review" if args.review else folder
        if (take_dir/args.take).is_file() and (not args.ids or folder.name in args.ids):
            audit(take_dir,recognizer,args.take,args.output)
