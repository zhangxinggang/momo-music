import { readFileSync } from "node:fs";
export const forms = readFileSync(new URL("./vendor/yovoice/references/song-forms.md", import.meta.url), "utf8");
const skill = name => readFileSync(new URL(`../../.agents/skills/momo-${name}/SKILL.md`, import.meta.url), "utf8");
const reference = name => readFileSync(new URL(`../../.agents/skills/momo-lyrics/references/${name}.md`, import.meta.url), "utf8");
export const guides = {
  hook: skill("hook"), review: skill("lyric-review"), prosody: skill("prosody"), title: skill("song-title"),
  duet: reference("lyric-rules"), rap: reference("rhyme-library"), story: reference("storytelling"),
};
export default skill("lyrics");
