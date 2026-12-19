"""Write a local listening and evidence report for the generated songs."""
from pathlib import Path
from html import escape
from html.parser import HTMLParser
import json
import statistics
from urllib.parse import quote, unquote, urlsplit
from zipfile import ZipFile, ZIP_STORED
import argparse

ALBUM=Path(__file__).resolve().parents[2]/"outputs/2026-12-12"
def read(path):return json.loads(path.read_text(encoding="utf8"))
def link(url,label):return '<a href="'+escape(str(url),quote=True)+'">'+escape(str(label))+'</a>'
def audio(path):return '<audio controls preload="none" src="'+escape(str(path),quote=True)+'"></audio>'

def write_report():
    chart=read(ALBUM/"references.json")
    reference=read(ALBUM/"reference-vocal.json")
    songs=[]
    for folder in sorted(ALBUM.glob("[0-9][0-9]")):
        if (folder/"audit.json").exists() and (folder/"song.wav").exists():
            songs.append((folder,read(folder/"audit.json"),read(folder/"generation.json")))
    title="十首歌 · 歌词、曲谱与人声验收"
    html=['<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
          '<title>'+title+'</title><style>body{font:16px/1.65 system-ui,sans-serif;color:#262a26;background:#fcfbf7;max-width:970px;margin:40px auto;padding:0 18px}h1,h2,h3{line-height:1.3}h1{font-size:2.15rem}a{color:#136454}section{border-top:1px solid #a5b1a8;padding:12px 0 24px}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;border-bottom:1px solid #d7d6ce;padding:5px 8px}audio{max-width:100%;vertical-align:middle}details{margin:.6em 0}pre{white-space:pre-wrap;font:inherit}nav{display:flex;gap:.8em;flex-wrap:wrap}.small{font-size:.9em;color:#454d47}label{display:inline-block;margin-right:1em}</style><main><h1>'+title+'</h1>',
          '<p>2026 年 12 月 12 日。作品采用普通话主歌和两次副歌。每首均可试听整曲、单听干声，或打开逐字配谱。</p>']
    if songs and all((d/"comparison.json").is_file() for d,_,_ in songs):
        rows=[read(d/"comparison.json") for d,_,_ in songs]
        initial=statistics.median(r["initial_syllable_error"] for r in rows)
        final=statistics.median(a["asr"]["syllable_error_rate"] for _,a,_ in songs)
        html.append('<p><strong>'+f'{sum(r["all_pass"] for r in rows)} / {len(rows)} 首通过全部自动检查。'+
                    '</strong>'+f' 逐曲错音节率的中位数从初版的 {initial:.1%} 降至交付版的 {final:.1%}。'+
                    '打开每首的“初版与复唱对比”可核对实际干声。</p>')
    html.append('<nav>'+''.join(link('#song'+d.name,a['title']) for d,a,_ in songs)+link('#rules','参考与规则')+'</nav>')
    for folder,a,g in songs:
        id=folder.name;st=a["stats"]
        lyric=(folder/"歌词.txt").read_text(encoding="utf8").split("\n\n",1)[-1]
        chorus=lyric.split("\n\n")[1]
        source='模型谱曲' if g["score"]=="studio-model" else '本地作曲器'
        failed=[key for key,value in a['checks'].items() if not value]
        length=statistics.median(len(line["text"]) for line in a["lines"])
        spacing=statistics.median(r["start"]-l["start"] for l,r in zip(a["lines"],a["lines"][1:]))*a["bpm"]/60
        html+=['<section id="song'+id+'"><h2>'+escape(a["title"])+'</h2>',
               '<p>'+f'{a["duration"]:.0f} 秒 · {a["bpm"]:g} BPM · {escape(g["track"]["voiceName"])} · {source}'+'</p>',
               '<p><strong>副歌</strong><br>'+escape(chorus).replace('\n','<br>')+'</p>',
               '<p class="small">'+f'每句字数中位数 {length:g}，相邻句首的中位间隔 {spacing:.2f} 拍。'+'</p>',
               '<label>整曲 '+audio(id+'/song.wav')+'</label><label>干声 '+audio(id+'/vocal.wav')+'</label>',
               '<p>'+ '　'.join(link(id+'/'+quote(f),t) for f,t in [('歌词.txt','歌词'),('vocal.musicxml','MusicXML 带词谱'),('vocal.mid','MIDI'),('work.json','作品数据'),('audit.json','逐句验收')])+'</p>',
               '<p class="small">'+f'逐字音高符合率 {100*st["within_one_semitone"]:.0f}%　句中最长低电平 {st["max_quiet_within_line_ms"]} 毫秒　有效动态 {st["active_dynamics_db"]:.1f} dB　音高相邻帧变化 P90 {st["adjacent_pitch_step_p90_cents"]:.0f} 音分'+'</p>',
               '<p>'+('需复查 '+escape(', '.join(failed)) if failed else '本轮自动检查全部通过。')+'</p>',
               '<details><summary>展开完整歌词和识别复核</summary><pre>'+escape(lyric)+'</pre>']
        if 'asr' in a:html.append('<p>独立识别的汉字错字率 '+f'{100*a["asr"]["char_error_rate"]:.0f}%'+ '，同音字、唱腔和识别器误判都计入。逐段识别见验收文件。</p>')
        html.append('</details>')
        if (folder/"带词五线谱.svg").is_file():
            score=id+'/'+quote('带词五线谱.svg')
            html.append('<details><summary>展开带词五线谱</summary><p>'+link(score,'打开或打印五线谱')+
                        '</p><img loading="lazy" width="100%" src="'+score+'" alt="'+escape(a['title'])+'的带词五线谱"></details>')
        if (folder/"speech-control.json").is_file():
            control=read(folder/"speech-control.json")
            html.append('<p class="small">同曲普通话朗读对照按句拉齐时长，再校正整体音区后，'+
                        f'{100*control["register_adjusted"]:.1f}% 的字落在目标音高一半音以内。'+
                        link(id+'/speech-control.json','朗读对照数据')+'</p>')
        if (folder/"comparison.json").exists():
            comparison=read(folder/"comparison.json")
            initial=read(folder/"initial/audit.json")
            revised=read(folder/"review/audit.json")
            html.append('<details><summary>初版与复唱对比</summary><p>按不计声调的普通话音节计算编辑距离。'+
                        f'初版错音节率 {100*comparison["initial_syllable_error"]:.0f}%，复唱 {100*comparison["revision_syllable_error"]:.0f}%。'+
                        f'音高符合率由 {100*initial["stats"]["within_one_semitone"]:.0f}% 到 {100*revised["stats"]["within_one_semitone"]:.0f}%。'+
                        '</p><label>初版 '+audio(id+'/initial/vocal.wav')+'</label><label>复唱 '+audio(id+'/review/vocal.wav')+'</label></details>')
            if (folder/"first-review-audit.json").exists():
                before=read(folder/"first-review-audit.json")["stats"]["max_quiet_within_line_ms"]
                after=revised["stats"]["max_quiet_within_line_ms"]
                html.append('<p class="small">'+f'再次修复了长音上辅音闭塞过久的问题。句中最长低电平由首次复唱的 {before} 毫秒变为 {after} 毫秒。'+'</p>')
        html.append('</section>')
    html+=['<h2 id="rules">参考与创作规则</h2>',
           '<p>榜单选用北京时间 08:35 的抖音热歌榜快照。30 首均从各自的抖音曲目记录读取速度，范围 63–170 BPM，中位数 98。21 首有额外的音乐时间标记，其中 16 首相邻标记的中位间隔约为 8 拍，5 首约为 4 拍。创作用四四拍，两小节容纳一句，句尾安排延音与休止。'+link(chart["chart"],"榜单来源")+'</p>',
           '<p>20 首有抖音关联的同步词，另有两首匹配到同名同歌手的网易云发行版。排除一首平台标为说话的条目后，21 首里有 20 首出现完整歌词行重复。统计依据是关联词文件，可能覆盖整段发行录音。创作用可独立听懂的短句作副歌，重唱时保留旋律重音，第二主歌补入新动作。'+link("references.json","逐曲来源和数值")+'</p>',
           '<p>选用海来阿木独唱版《梦底》。公开词时间轴中，句首间隔中位数约四秒，八句副歌在 0:56、1:49 和 2:23 起唱。两份公开编谱的标速分别为 56 和 113 BPM。创作沿用叙事主歌、口语副歌与整句回归，十首的题材和旋律分别生成。'+link(chart["mengdi"]["release"],"独唱发行版")+' · '+link(chart["mengdi"]["lrc"],"时间轴快照来源")+' · '+link(chart["mengdi"]["two_scores"][0],"编谱一")+' · '+link(chart["mengdi"]["two_scores"][1],"编谱二")+'</p>',
           '<p>可核对的同步词中，有 17 首以汉字行为主且适用于歌唱。先逐曲算每句字数的中位数，再取曲间四分位数，结果为 7、9.5、11 字。短篇样歌采用 5–10 字的乐句，给副歌关键词留长音。</p>',
           '<h2>人声怎样检查</h2>',
           '<p>《梦底》的公开试听片段经 MDX-Net 估计人声，用 Praat 每 10 毫秒提取基频，取连续有声音高帧。原唱参考的相邻音高变化 P90 为 '+str(reference['stats']['adjacent_pitch_step_p90_cents'])+' 音分，有效动态约 '+str(reference['stats']['active_dynamics_db'])+' dB。分离录音保留部分伴奏和混响，数值供听感对照。</p>',
           '<p>每首都从成品干声重新估计基频。逐字符合率统计音符中部离目标音高一半音以内的比例，分母保留无法估计的字。另查歌词与 MusicXML、两次副歌、声轨时长、爆音、长音和乐句内部停顿。本批工程门槛为逐字符合率至少 80%、句内低电平不长于 220 毫秒、连续有声帧的相邻变化 P90 不高于 90 音分、有效动态至少 6 dB。情绪和咬字请结合干声与完整歌词判断。</p>',
           '<p>复唱由本机工作室调用绮萱 v2.7 与 DiffSinger，预测辅音和元音时长、音高曲线、气声与发声强度。独立复核使用 SenseVoice 普通话识别，另算不计声调的音节错误率，40% 为本次复查门槛。该指标也受歌唱识别误差影响。所有人声均为 AI 合成。'+link('https://github.com/yqzhishen/qixuan-diffsinger','绮萱声库')+' · '+link('https://github.com/openvpi/DiffSinger','DiffSinger')+'</p>',
           '<details><summary>抖音前 30 首与取证范围</summary><table><tr><th>排名</th><th>版本 / 歌手</th><th>BPM</th><th>关联同步词</th></tr>']
    tags=[(r.get('audio_event') or {}).get('confidence_event') for r in chart['tracks']]
    html.insert(-1,'<p>抖音曲目记录把 '+str(tags.count('sing'))+' 首标为演唱、'+str(tags.count('music'))+
                ' 首标为音乐、'+str(tags.count('speech'))+' 首标为说话，其余缺少标签。'+
                '另用 Windows 普通话朗读引擎朗读每首初版歌词，逐句对齐时长并校正整体音区，再比较两种声音与同一旋律的吻合程度。该对照检验旋律演唱，感情表达留给实际试听。</p>')
    if (ALBUM/"chart-vocal-samples.json").exists():
        for example in read(ALBUM/"chart-vocal-samples.json"):
            st=example['stats']
            html.insert(-1,'<p>另抽查榜单第 '+str(example["rank"])+' 首《'+escape(example["title"])+'》同名同艺人的发行版，'+
                        f'从公开试听第 {example["start_seconds"]} 秒起取 {example["seconds"]:.0f} 秒。'+
                        f'估计人声的相邻音高变化 P90 为 {st["adjacent_pitch_step_p90_cents"]:.0f} 音分，有效动态为 {st["active_dynamics_db"]:.1f} dB。'+
                        link(example["url"],"发行版试听")+' · '+link("chart-vocal-samples.json","分离与量测")+'</p>')
    if (ALBUM/"connected-release-vocals.json").exists():
        samples=read(ALBUM/"connected-release-vocals.json")["samples"]
        usable=[r["stats"] for r in samples if r["included_in_vocal_summary"]]
        if usable:
            step=statistics.median(s["adjacent_pitch_step_p90_cents"] for s in usable)
            dynamics=statistics.median(s["active_dynamics_db"] for s in usable)
            html.insert(-1,'<p>另从抖音直接关联的 '+str(len(samples))+' 个汽水音乐发行版各取 4.32 秒公开音频。'+
                        '其中 '+str(len(usable))+' 段含有足够连续、清晰的估计人声。'+
                        f'逐段相邻音高变化 P90 的中位数为 {step:.1f} 音分，有效动态中位数为 {dynamics:.1f} dB。'+
                        '链接指向关联发行版，短视频采用的剪辑可能不同。'+link("connected-release-vocals.json","各段来源、时间点及筛选结果")+'</p>')
    for r in chart['tracks']:
        html.append('<tr><td>'+str(r["rank"])+'</td><td>'+link(r["url"],r["title"])+' / '+escape(r["artist"])+'</td><td>'+str(r["bpm"])+'</td><td>'+('已核对' if 'lyrics' in r else '缺少匹配词')+'</td></tr>')
    html.append('</table></details></main></html>')
    (ALBUM/"试听与验收.html").write_text('\n'.join(html),encoding="utf8")
    return songs

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--zip",action="store_true")
    args=parser.parse_args()
    songs=write_report()
    if args.zip:
        assert len(songs)==10 and all(read(d/"comparison.json")["all_pass"] for d,_,_ in songs), "缺少逐曲验收"
        class LocalLinks(HTMLParser):
            def handle_starttag(self, tag, attrs):
                for key, value in attrs:
                    if key in {"href","src"} and value:
                        target=urlsplit(value)
                        if not target.scheme and target.path:
                            assert (ALBUM/unquote(target.path)).is_file(), value
        LocalLinks().feed((ALBUM/"试听与验收.html").read_text(encoding="utf8"))
        destination=ALBUM.parent/"十首原创歌曲-20261212.zip"
        with ZipFile(destination,"w",ZIP_STORED) as out:
            for path in sorted(ALBUM.rglob("*")):
                if path.is_file():out.write(path,path.relative_to(ALBUM))
