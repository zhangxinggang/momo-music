// stdin: [{rank, lines: string[]}] of cleaned Chinese lyric lines. Output contains counts only.
import { endRhyme } from "../packages/music-core/rhyme.ts";
import { readFileSync } from "node:fs";

const records = JSON.parse(readFileSync(0,"utf8"));
function analyze({rank, lines}) {
  const unique = [...new Set(lines)];
  const repeated = lines.filter((line,i) => i && line!==lines[i-1] &&
    lines.slice(i+1).some((next,j) => j>0 && line===next && lines[i+j]===lines[i-1]));
  const sounds = new Map(unique.map(line=>[line,endRhyme(line)]));
  const pairs = new Set();
  let rhymes = 0, near = 0;
  for (let i=0; i<lines.length; i++) {
    for (const gap of [1,2]) {
      const a = lines[i], b = lines[i+gap];
      if (!b || a.at(-1)===b.at(-1) || pairs.has(a+" "+b)) continue;
      const r = sounds.get(a), s = sounds.get(b);
      if (!r || !s) continue;
      pairs.add(a+" "+b);
      if (r===s) rhymes++;
      if (a.slice(0,2)===b.slice(0,2)) near++;
    }
  }
  const has = pattern => unique.some(s => pattern.test(s));
  return {rank, count:lines.length, couplet:!!repeated.length, firstSecond:has(/我/)&&has(/你/),
    question:has(/怎么|为何|为什么|难道|可否|是否|哪[个里天]|能否|谁|[吗呢]$/),
    timePair:has(/从前|当[初年时]|那[年时天]|曾经|过去|以前/)&&has(/今[天夜]|如今|现在|后来|此刻|而今/),
    senses:has(/听|声|响|静|闻|香|烫|冷|热|凉|暖|湿|疼|痛|咸|苦|甜|酸/),
    objects:has(/雨|雪|窗|门|灯|街|伞|衣|海|花|月|风|车|烟|酒|床|信|纸|手|眼/),
    pairs:pairs.size, rhymes, near};
}
const tracks = records.filter(t=>t.lines.length>=6).map(analyze);
const count = key=>tracks.filter(t=>t[key]).length;
const sum = key=>tracks.reduce((n,t)=>n+t[key],0);
console.log(JSON.stringify({total:tracks.length,couplet:count("couplet"),firstSecond:count("firstSecond"),
 question:count("question"), timePair:count("timePair"),senses:count("senses"),objects:count("objects"),
 repeatedOpenings:count("near"),rhymeSongs:count("rhymes"),pairs:sum("pairs"),rhymes:sum("rhymes"),tracks},null,2));
