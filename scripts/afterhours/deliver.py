"""Assemble the complete continuous programme and offline edition from final masters."""
import argparse, csv, json, subprocess, re, sys, time, zipfile
from pathlib import Path
import imageio_ffmpeg as ff
import numpy as np
import soundfile as sf
from mix import album, ROOT, hashfile, fs

title='把夜唱到天亮'
scratch=ROOT/'.build'/'afterhours-sequence'
scratch.mkdir(parents=True,exist_ok=True)
ffmpeg=ff.get_ffmpeg_exe()
read=lambda p:json.loads(p.read_bytes())
def stamp(ms):
    m,rem=divmod(ms,60000)
    return f'{m:02}:{rem//1000:02}.{rem%1000:03}'
def verify_piece(n):
    folder=album/f'{n:02}'
    w=read(folder/'work.json')
    spec=read(folder/'production.json')
    report=read(folder/'mix.json')
    qa=read(ROOT/f'.build/afterhours-diction/{n:02}.json')
    assert spec['id']==f'{n:02}' and report['id']==n
    assert not spec['review'],(n,spec['review'])
    assert all(hashfile(folder/f)==digest for f,digest in report['hashes'].items()),n
    assert qa['source']['audio']==report['hashes']['raw.wav'] and qa['source']['segments']==spec['digest']==report['hashes']['segments.json']
    assert qa['syllables']==len(w['words'])
    assert w['mood']['drawMode']==('state' if n<=15 else 'waveform')
    assert 1<=report['lift']<9 and -15.5<report['lufs']<-13 and report['dbtp']<=-1
    assert -36<report['stereo']<-3
    assert len([s for s in w['sections'] if s['role']=='chorus'])>=2
    assert all(0.1<r['active_delta_db']<8 for r in report['sections'] if 'active_delta_db' in r),n
    assert (folder/'lyrics.txt').read_text('utf8').strip()=='《'+w['title']+'》\n\n'+w['mood']['lyricDraft']
    assert len(spec['cues'])==len([l for l in w['mood']['lyricDraft'].splitlines() if l])
    # Inspect the entire MP3, including its decoder delay, cover and timeline.
    result=subprocess.run([ffmpeg,'-hide_banner','-xerror','-i',str(folder/'song.mp3'),'-map','0:a:0','-f','s16le','-'],capture_output=True,check=True)
    data=result.stderr.decode('utf8','replace')
    assert 'mjpeg' in data and w['title'] in data and 'stereo' in data,(n,data[:700])
    x=np.frombuffer(result.stdout,'<i2').reshape(-1,2)
    original,sr=sf.read(folder/'master.wav',dtype='int16')
    assert sr==fs and len(x)>=len(original)
    # LAME delay is 1105 samples in a 1152-sample MPEG audio frame.
    # A final packet shorter than 47 samples can decode with zero padding.
    padding=len(x)-len(original)
    if padding:
        assert padding==47-len(original)%1152 and not x[len(original):].any(),(n,padding)
        x=x[:len(original)]
    assert x.max()<32767 and x.min()>-32768
    sub=x[::16].astype('f'); src=original[::16].astype('f')
    corr=np.sum(sub*src)/np.sqrt(np.sum(sub*sub)*np.sum(src*src))
    assert corr>.98,(n,corr)
    for s in read(folder/'segments.json'):
        a,b=[round(t*fs/1000) for t in s['time']]
        assert np.std(x[a:b:10].astype('f'))>100
    intervals=[]
    for section in w['sections']:
        if section['role']=='chorus':
            notes=[p['pitch'] for p in w['notes'] if section['start']<=p['beat']<section['end']]
            intervals.extend(abs(np.diff(notes)))
    row=[spec['id'],w['title'],'心情' if n<=15 else '自定义曲线',w['key'],w['bpm'],report['seconds'],
         len(spec['cues']),len(w['words']),len(w['notes']),len(w['arrangement']['events']),
         round(100*float(np.mean(np.array(intervals)<=2)),1),report['lufs'],report['dbtp'],report['lift'],
         round(float(np.mean([r['active_delta_db'] for r in report['sections'] if 'active_delta_db' in r])),2),
         qa['median_abs_cents'],qa['p95_abs_cents'],qa['max_quiet_ms'],qa['asr_edits'],qa['acoustic_flags'],qa['joint_flags'],round(float(corr),5)]
    print(spec['id'],w['title'],'full MP3 verified',row[11:],flush=True)
    return w,spec,row

def build_sequence(tracks,out):
    previous=None
    frames=0
    chapters=[]
    lyrics=['[ti:'+title+']','[ar:Momo Music]','[al:'+title+']']
    cross=round(.88*fs)
    curve=np.linspace(0,1,cross,dtype='float32')[:,None]
    first=np.cos(np.pi/2*curve)
    second=np.sin(np.pi/2*curve)
    with sf.SoundFile(out,'w',samplerate=fs,channels=2,subtype='PCM_16') as writer:
        for work,spec,_ in tracks:
            folder=album/spec['id']
            x,rate=sf.read(folder/'master.wav',dtype='float32')
            assert rate==fs and x.shape[1]==2 and len(x)>cross*4
            # All joins fall in the instrumental tail and pickup, never across a word.
            assert spec['cues'][0]['at']>1.5 and work['sections'][-1]['role']=='outro'
            t=round(frames*1000/fs)
            chapters.append((t,work['title']))
            lyrics.append('['+stamp(t)+']'+spec['id']+'  '+work['title'])
            for l in spec['cues']:
                lyrics.append('['+stamp(t+round(1000*l['at']))+']'+l['text'])
            tail=round(1000*work['sections'][-1]['start']*60/work['bpm'])
            lyrics.append('['+stamp(t+tail)+']')
            if previous is not None:
                join=previous*first+x[:cross]*second
                assert np.max(abs(join))<.94
                writer.write(join)
                writer.write(x[cross:-cross])
            else:writer.write(x[:-cross])
            previous=x[-cross:]
            frames+=len(x)-cross
        writer.write(previous)
        frames+=cross
    assert sf.info(out).frames==frames
    ends=[t for t,_ in chapters[1:]]+[round(frames*1000/fs)]
    metadata=[';FFMETADATA1','album='+title,'title='+title,'artist=Momo Music','genre=Mandopop']
    for i,((start,name),end) in enumerate(zip(chapters,ends),1):
        metadata+=['[CHAPTER]','TIMEBASE=1/1000',f'START={start}',f'END={end}',f'title={i:02}  {name}']
    (scratch/'chapters.txt').write_text('\n'.join(metadata)+'\n','utf8')
    return frames,lyrics,chapters

def encode_album(wav,dest,frames,chapters):
    args=['-c:a','libmp3lame','-b:a','256k','-id3v2_version','3'] if dest.suffix=='.mp3' else ['-c:a','flac','-compression_level','5']
    subprocess.run([ffmpeg,'-v','error','-xerror','-y','-i',str(wav),'-i',str(scratch/'chapters.txt'),'-i',str(album/'cover.jpg'),
       '-map','0:a:0','-map','2:v:0','-map_metadata','1','-map_chapters','1',*args,'-c:v','copy','-disposition:v:0','attached_pic',
       '-metadata:s:v','title=Cover','-metadata:s:v','comment=Cover (front)',str(dest)],check=True)
    # Verify the final file from disk, not the intermediate WAV.
    info=sf.info(dest)
    assert info.frames==frames and info.channels==2 and info.samplerate==fs,(dest,info.frames,frames)
    with sf.SoundFile(dest) as decoded,sf.SoundFile(wav) as reference:
        consumed=0
        for chunk in decoded.blocks(blocksize=fs*10,dtype='int16'):
            ref=reference.read(len(chunk),dtype='int16')
            if dest.suffix=='.flac':assert np.array_equal(chunk,ref)
            else:
                assert chunk.min()>-32768 and chunk.max()<32767
                a=chunk[::13].astype('f')
                b=ref[::13].astype('f')
                correlation=np.sum(a*b)/max(.0001,np.sqrt(np.sum(a*a)*np.sum(b*b)))
                assert correlation>.974,(consumed,correlation)
            consumed+=len(chunk)
        assert consumed==frames
    probe=subprocess.run([ffmpeg,'-hide_banner','-i',str(dest),'-t','0.02','-f','null','-'],capture_output=True,check=True)
    text=probe.stderr.decode('utf8','replace').split('Stream mapping:')[0]
    assert 'mjpeg' in text and 'stereo' in text and title in text,text[:1300]
    if dest.suffix=='.mp3':
        assert [round(float(s)*1000) for s in re.findall(r'Chapter #0:\d+: start ([0-9.]+)',text)]==[t for t,_ in chapters],text[:1000]
        assert all(name in text for _,name in chapters)
    print('Verified',dest.name,info.frames,round(info.duration,2),flush=True)

def package(tracks):
    subprocess.run(['node','--experimental-strip-types','scripts/afterhours/player.mjs'],cwd=ROOT,check=True)
    paths=['index.html','cover.jpg',title+'.mp3',title+'.lrc','曲目表.csv','制作核验.csv','使用说明.txt',
           'chart/douyin-top50.csv','chart/profile.json','chart/README.md']
    for _,spec,_ in tracks:
        paths.extend(spec['id']+'/'+name for name in ['song.mp3','lyrics.lrc','lyrics.txt','score.mid','score.musicxml'])
    dest=ROOT/'outputs'/(title+'-离线专辑.zip')
    with zipfile.ZipFile(dest,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for path in paths:
            c=zipfile.ZIP_STORED if path.endswith(('.mp3','.jpg')) else zipfile.ZIP_DEFLATED
            if path=='chart/README.md':
                # Only project-local links point outside this portable directory.
                body=(album/path).read_text('utf8')
                z.writestr(path,re.sub(r'\[([^\]]+)\]\(\.\./[^)]+\)',r'\1',body))
            else:z.write(album/path,path,compress_type=c)
    with zipfile.ZipFile(dest) as z:
        assert z.testzip() is None and z.namelist()==paths
        for p in paths:
            if p=='chart/README.md':
                assert b'../' not in z.read(p)
            else:assert z.getinfo(p).file_size==(album/p).stat().st_size
    print('Verified',dest,len(paths),flush=True)

def main(args):
    tracks=[]
    for n in range(1,args.test_count+1 if args.test_count else 31):
        selected=album/f'{n:02}'/'selection.json'
        if args.watch:
            while not selected.is_file():time.sleep(12)
            assert read(selected)['chosen']==hashfile(selected.parent/'raw.wav')
        tracks.append(verify_piece(n))
    subprocess.run([sys.executable,str(Path(__file__).with_name('verify-scores.py'))],check=True)
    target=scratch if args.test_count else album
    tail=scratch/'session.wav'
    frames,lyrics,chapters=build_sequence(tracks,tail)
    (target/(title+'.lrc')).write_text('\n'.join(lyrics)+'\n','utf8')
    with (target/'曲目表.csv').open('w',encoding='utf-8-sig',newline='') as f:
        writer=csv.writer(f)
        writer.writerow(['序号','专辑起点','曲目','创作输入','主题','调性','BPM','单曲时长秒'])
        for ((w,spec,row),(start,name)) in zip(tracks,chapters):
            writer.writerow([spec['id'],stamp(start),name,row[2],w['prompt'],*row[3:6]])
    with (target/'制作核验.csv').open('w',encoding='utf-8-sig',newline='') as f:
        writer=csv.writer(f)
        writer.writerow(['编号','曲目','创作输入','调性','BPM','时长秒','歌词行数','音节数','旋律音符数','伴奏事件数','副歌相邻音高差不超过两半音占比%',
                         '整曲LUFS-I','真峰值dBTP','最强副歌与主歌平均LU差','歌唱段人声相对伴奏dB','中心绝对音差中位音分','中心绝对音差P95音分',
                         '最长字中低电平毫秒','清唱语音识别拼音编辑数','声学疑点数','联合疑点数','MP3与母带相关度'])
        writer.writerows(row for _,_,row in tracks)
    for ext in ['.mp3','.flac']:encode_album(tail,target/(title+ext),frames,chapters)
    if args.test_count:return
    assert len({w['id'] for w,_,_ in tracks})==len({w['title'] for w,_,_ in tracks})==30
    assert len({hashfile(album/spec['id']/'master.wav') for _,spec,_ in tracks})==30
    assert sum(row[2]=='心情' for _,_,row in tracks)==15
    info=f"""把夜唱到天亮   /   Momo Music

解压整个目录，双击 index.html 开始播放。离线播放器可以切换曲目，按字显示歌词。点任意一句可跳转。每首歌都能单独下载歌词和乐谱。

连续版《把夜唱到天亮》时长 {stamp(round(frames*1000/fs))}。MP3 有 30 个章节，部分播放器可用章节直接选曲。同名 LRC 与连续版对齐。开头 15 首从心情变化出发，后 15 首用独立绘制的强弱包络控制旋律和编曲。曲目顺序及起点见曲目表。

每个编号文件夹内有单曲 MP3、逐句同步 LRC、纯文本歌词、含乐队的 MIDI 和人声 MusicXML。录音使用工作室的绮萱合成歌声及采样乐器，混音另加拨弦、节奏和空间效果。歌词和旋律均为原创。榜单资料及覆盖说明在 chart 文件夹内。

制作核验按完整单曲测量。真峰值使用四倍过采样，声部差值比较歌唱区间的主唱和伴奏。音准取每个音符稳定段的基频。语音识别用来找需要复听的字，识别差异包含同音词、连读和拖腔带来的误差，不能直接当成唱错字数。
"""
    (target/'使用说明.txt').write_text(info,'utf8')
    package(tracks)
if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--watch',action='store_true',help='wait for each reviewed mix')
    p.add_argument('--test-count',type=int,choices=range(1,31))
    main(p.parse_args())

