"""Compare a retake in the full stereo mix before using it for the local album."""
from pathlib import Path
import argparse, json, os, re, shutil, time
import numpy as np
import soundfile as sf
import sherpa_onnx
from scipy.signal import resample_poly
from pypinyin import lazy_pinyin
import mix, diction

diction.lazy_pinyin=lazy_pinyin
album=mix.album
base=mix.ROOT/'.build'
retakes=base/'afterhours-retakes'
comparison=base/'afterhours-auditions'
originals=base/'afterhours-originals'
tracks=['raw.wav','vocal.wav','master.wav','song.mp3','lead.flac','backing.flac','mix.json']
read=lambda f:json.loads(f.read_bytes())
def save(f,obj):f.write_text(json.dumps(obj,ensure_ascii=False,indent=2),'utf8')
def check_phrase(rec,folder,phrase):
    with sf.SoundFile(folder/'song.mp3') as reader:
        assert reader.samplerate==44100
        a,b=[round(ms*44.1) for ms in phrase['time']]
        reader.seek(a)
        pcm=resample_poly(reader.read(b-a,dtype='float32').mean(axis=1),160,441)
    stream=rec.create_stream()
    stream.accept_waveform(16000,pcm)
    rec.decode_stream(stream)
    text=''.join(re.findall(r'[\u3400-\u9fff]',stream.result.text))
    edits=diction.align(phrase['syllables'],text)
    return {'text':text,'edits':len(edits)}
def choose(num,rec):
    key=f'{num:02}'
    folder=album/key
    trial=retakes/key
    info=read(trial/'report.json')
    current=read(folder/'mix.json')
    final=folder/'selection.json'
    if final.exists() and read(final)['chosen']==current['hashes']['raw.wav']:return
    old=diction.REPORT/(key+'.json')
    assert info['source']==read(old)['source'] and current['hashes']['raw.wav']==info['source']['audio']
    report={'initial':info['original_edits'],'chosen':current['hashes']['raw.wav'],'updated_segments':[],'status':'original'}
    if info['status']!='candidate':
        save(final,report)
        print(key,'original',flush=True)
        return
    qa=read(trial/'diction.json')
    assert info['candidate']==qa['source'] and qa['source']['audio']==mix.hashfile(trial/'raw.wav')
    assert qa['source']['segments']==mix.hashfile(folder/'segments.json')
    assert qa['asr_edits']<info['original_edits'] and qa['acoustic_flags']<=read(old)['acoustic_flags']
    other=comparison/key
    other.mkdir(parents=True,exist_ok=True)
    for f in ['work.json','production.json','segments.json']:shutil.copyfile(folder/f,other/f)
    shutil.copyfile(trial/'raw.wav',other/'raw.wav')
    mix.album=comparison
    try:mix.mix(num)
    finally:mix.album=album
    new=read(other/'mix.json')
    assert new['hashes']['raw.wav']==qa['source']['audio']
    ratings=[]
    for s in qa['phrases']:
        if s['index'] in info['accepted']:
            ratings.append(dict(index=s['index'],reference=s['text'],original=check_phrase(rec,folder,s),new=check_phrase(rec,other,s)))
    report['comparisons']=ratings
    accept=all(r['new']['edits']<=r['original']['edits'] for r in ratings)
    if accept and abs(new['lufs']-current['lufs'])<.55 and new['dbtp']<=-1:
        archive=originals/key
        archive.mkdir(parents=True,exist_ok=True)
        for name in tracks:
            if not (archive/name).exists():os.link(folder/name,archive/name)
        if not (archive/'diction.json').exists():os.link(old,archive/'diction.json')
        for f in tracks:(other/f).replace(folder/f)
        shutil.copyfile(trial/'diction.json',other/'diction.json')
        (other/'diction.json').replace(old)
        report.update(status='retake',chosen=qa['source']['audio'],updated_segments=info['accepted'],after=qa['asr_edits'])
    save(final,report)
    print(key,report['status'],report['updated_segments'],flush=True)
def main():
    p=argparse.ArgumentParser()
    p.add_argument('--watch',action='store_true')
    p.add_argument('numbers',type=int,nargs='*')
    args=p.parse_args()
    comparison.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(album/'cover.jpg',comparison/'cover.jpg')
    rec=sherpa_onnx.OfflineRecognizer.from_sense_voice(model=str(diction.ASR/'model.int8.onnx'),
            tokens=str(diction.ASR/'tokens.txt'),language='zh',num_threads=1,use_itn=False)
    pending=set(args.numbers or range(1,31))
    while pending:
        for num in sorted(pending):
            k=f'{num:02}'
            if not (retakes/k/'report.json').exists() or not (album/k/'mix.json').exists():continue
            choose(num,rec)
            pending.remove(num)
        if pending and not args.watch:raise RuntimeError(sorted(pending))
        if pending:time.sleep(8)
if __name__=='__main__':main()

