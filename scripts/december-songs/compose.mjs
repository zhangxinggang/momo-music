import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { newMoodWork } from "../../packages/music-core/mood.ts";
import { composeLyricScore, planLyricScore } from "../../packages/music-core/lyric-score.ts";
import { workUnitCues } from "../../packages/music-core/lyric-timing.ts";
import { singingSegments } from "../../packages/music-core/singing.ts";
import { vocalMusicXml } from "../../apps/desktop/src/vocal-xml.ts";
import { exportMidi } from "../../apps/desktop/src/score-files.ts";

// Original lyric briefs. First verse, refrain, answering verse. Return to the refrain.
const songs = [
 ["灯留一盏",48,"ballad","male","末班车过了糖水摊|锅底还温着半碗甜","灯留一盏等你转弯|先别开口说多晚|趁热把这碗喝完","你低头捧起蓝边碗|白雾替你擦了擦眼"],
 ["雨借我半边",41,"pop","female","你把伞往我这边偏|自己肩头湿了一片","雨借我半边|别让你一个人淋遍|两串鞋印并成一线","过街我换到你左边|风吹过来我挡在前"],
 ["退潮的刻度",50,"ballad","female","木桩上刻着我八岁|那道浅痕刚过你膝","海退一步我走一步|脚底的沙还认得路|你在岸上喊我慢些","如今我弯腰系鞋带|小小的脚踩进浪来"],
 ["修好明天",40,"dance","male","链条一跳你就摔跤|膝上贴着一只小猫","叮铃叮铃往前摇|补好的轮胎也会跑|让风追着那只小猫","我松开扶车的手掌|你绕回来冲我按响"],
 ["一张慢车票",46,"ballad","male","车票夹在旧书中间|终点那栏洇了个圈","慢一点到站|让窗上的山再转弯|我想记住你挥的手","隧道一黑我才看见|玻璃上映着我的脸"],
 ["把月亮对折",42,"pop","female","宿舍熄灯你还没睡|床沿垂着半张信纸","把月亮对折寄给你|展开就有两扇窗|一扇临海一扇向西","多年后拆开搬家箱|折痕里还藏着细沙"],
 ["橘子分你",44,"pop","male","长凳太窄挨着球场|你把比分抄在手上","橘子分你一半|酸得眯眼也别躲闪|输掉一场又怎么样","你用袖口擦去比分|伸手还想讨那一瓣"],
 ["风把麦穗压低",49,"ballad","female","镰刀挂回门后木钉|你掸下我袖口的泥","风把麦穗压得低|抬起头来全是金|这把新米先盛给你","灶上的水翻了三回|你说今年饭香得很"],
 ["替我收音",43,"pop","female","旋钮拧到最后一格|旧收音机轻轻打嗝","替我收下这一声|锅铲碰着碗的清晨|隔着千里听也很近","厨房那头忽然安静|你笑着说菜快糊了"],
 ["雪印往回走",47,"ballad","male","出门时天还没透亮|雪把石阶铺成信纸","沿着雪印往回走|大的旁边小的脚印|一步一步牵我的手","转身才看清那双鞋|是你小时穿的那双"],
];
const root = path.resolve(process.argv[2] ?? "outputs/2026-12-12");
for (const [i, [title, durationSeconds, style, voice, a, b, c]] of songs.entries()) {
  const id = String(i + 1).padStart(2,"0"), dir = path.join(root,id);
  if (existsSync(path.join(dir,"generation.json"))) continue;
  mkdirSync(dir,{recursive:true});
  const lyrics = [a,b,c,b].map(section => section.split("|").join("\n")).join("\n\n");
  const work = newMoodWork("acoustic_piano");
  Object.assign(work.mood,{style,gridMode:"production",durationSeconds,scene:title,lyricDraft:lyrics});
  const plan = planLyricScore(work.mood,lyrics,`${4800/durationSeconds} BPM`);
  Object.assign(work,composeLyricScore(plan,work.tracks[0].id),{title});
  work.mood.snapshot = {instrument:"acoustic_piano",interpretation:work.interpretation,scene:title};
  const cues = workUnitCues(work);
  const save = (file,data) => writeFileSync(path.join(dir,file),data);
  save("歌词.txt", title+"\n\n"+lyrics+"\n");
  save("work.json",JSON.stringify(work,null,2));
  save("vocal.musicxml",vocalMusicXml(work));
  save("vocal.mid",exportMidi(work,cues));
  save("singer.json",JSON.stringify({voice,segments:singingSegments(work)},null,2));
}
