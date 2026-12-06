# Add completed takes only. Existing user edits and unrelated rows always win.
import os,sqlite3,sys,uuid,wave,json,math,shutil,re
from pathlib import Path
import numpy as np
album=Path("outputs/tide")
db=Path(os.environ["APPDATA"])/"studio.momo.music/studio.sqlite3"
takes=Path(os.environ["LOCALAPPDATA"])/"studio.momo.music/singing/takes"
assert db.is_file() and takes.is_dir()
def validate(w,segments,file):
    secs=w['bars']*240/w['bpm']
    assert 205<secs<215 and w['vocal']['durationMs']==round(secs*1000)
    assert len(w['words'])>125 and ''.join(x['text'] for x in w['words']).strip()==w['mood']['lyricDraft'].replace('\n\n','\n')
    notes={n['id']:n for n in w['notes']}
    words=[notes[n] for word in w['words'] for n in word['notes']]
    assert all(a['beat']<b['beat'] for a,b in zip(words,words[1:]))
    events=w['arrangement']['events']
    assert set(e['part'] for e in events)=={'bass','chords','drums','strings'}
    assert all(0<=n['beat']<n['beat']+n['length']<=w['bars']*4+.001 for n in w['notes']+events)
    assert all(x['level']>0 and not x['mute'] and not x['solo'] for x in w['mood']['band']['mix'].values())
    with wave.open(str(file),'rb') as f:
        assert f.getnchannels()==2 and f.getframerate()==24000 and f.getsampwidth()==2
        x=np.frombuffer(f.readframes(f.getnframes()),dtype='<i2').reshape(-1,2).astype(float)/32768
    assert abs(len(x)/24000-secs)<.002 and .2<np.max(abs(x))<.98
    power=[]
    for seg in segments:
        a,b=[t*24 for t in seg['time']]
        y=x[a:b]
        power.append(10*math.log10(np.mean(y*y)+1e-12))
    assert min(power)>-48 and max(power)-min(power)<20, (file,power)
    assert segments[0]['time'][0]<31000 and segments[-1]['time'][1]>1000*(secs-31)
    return round(min(power),1),round(max(power),1)
def publish(c,folder,verify):
    if not (folder/'studio.json').exists():
        if verify: raise RuntimeError('Not mixed '+str(folder))
        return 0
    data=(folder/'studio.json').read_text('utf8')
    w=json.loads(data)
    song=str(uuid.UUID(w['id']))
    take=w['vocal']['id']
    assert re.fullmatch('[0-9a-f]{16}',take)
    wav=folder/(take+'.wav')
    if not wav.is_file():
        if verify: raise RuntimeError('Unrendered '+str(folder))
        return 0
    dest=takes/song/wav.name
    segs=json.loads((folder/'segments.json').read_text('utf8'))
    row=c.execute("SELECT data FROM works WHERE id=?",(song,)).fetchone()
    previous=(folder/'work.json').read_text('utf8')
    if row and row[0]!=previous:
        if not verify:
            if json.loads(row[0])!=w:print('PRESERVED EDIT',w['title'])
            return 1
        assert w==json.loads(row[0]) and dest.read_bytes()==wav.read_bytes()
        low,high=validate(json.loads(row[0]),segs,dest)
    else:
        assert not verify
        low,high=validate(w,segs,wav)
        dest.parent.mkdir(exist_ok=True)
        if not dest.is_file():
            with dest.open('xb') as out, wav.open('rb') as src:
                shutil.copyfileobj(src,out)
        assert dest.read_bytes()==wav.read_bytes()
        with c:
            if row:
                assert c.execute("UPDATE works SET data=? WHERE id=? AND data=?",(data,song,previous)).rowcount==1
            else:
                c.execute("INSERT INTO works(id,title,data,updated) VALUES(?,?,?,unixepoch())",(song,w['title'],data))
    print(folder.name,w['title'],low,high,flush=True)
    return 1
with sqlite3.connect(db,timeout=15) as c:
    verify='--verify' in sys.argv
    count=sum(publish(c,album/f'{n:02}',verify) for n in range(1,21))
    print('VERIFIED' if verify else 'IN LIBRARY',count)
    if verify:assert count==20
