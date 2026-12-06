// Bundle the score and timed lyrics into a self-contained file:// player.
// Audio and downloads remain beside it so no server or network is needed.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { moodCubics, scoreDrawing, activeCurve } from '../../packages/music-core/mood-curve.ts'

const root = new URL('../../outputs/afterhours/', import.meta.url)
const partial = process.argv.includes('--partial')
const read = file => fs.readFileSync(new URL(file, root), 'utf8')
const available = file => (fs.statSync(new URL(file, root), {throwIfNoEntry:false})?.size ?? 0) > 0
const tracks = []
const ms = value => Math.round(value * 1000) / 1000

function makeCurve(mood) {
  // Preserve the studio's cubic control points, including the extrema.
  const drawing = scoreDrawing(mood)
  const wave = drawing.drawMode === 'waveform'
  const parts = moodCubics(activeCurve(drawing))
  assert(parts.length, 'Missing curve')
  const xy = p => ms(p.x * 1000) + ',' + ms(wave ? 30 - p.y * 28 : 58 - p.y * 55)
  const path = 'M' + xy(parts[0].start) + parts.map(({first, second, end}) =>
    'C' + [first, second, end].map(xy).join(' ')).join('')
  return { wave, path, states: wave ? [] : mood.snapshot.timeline.map(p => [ms(p.start), p.category]) }
}

function syncLines(work, cues) {
  const notes = new Map(work.notes.map(n => [n.id, n]))
  const seconds = beat => ms(beat * 60 / work.bpm)
  const words = work.words.slice()
  return cues.map(({at, text}) => {
    const line = words.splice(0, [...text].length)
    assert.equal(line.map(w => w.text.trim()).join(''), text, 'Lyrics differ from score')
    const onsets = line.map(w => seconds(notes.get(w.notes[0]).beat))
    assert(Math.abs(onsets[0] - at) < .002, 'Cue differs from score')
    const last = notes.get(line.at(-1).notes.at(-1))
    return { at:ms(at), text, onsets, end:seconds(last.beat + last.length) }
  })
}

// The lights above the lyrics follow the actual lead part, including intros and
// instrumental breaks. Keep time in beats to avoid rounding at phrase changes.
function phrases(work) {
  const bars = Array.from({length: Math.ceil(work.bars / 2)}, () => [])
  const low = Math.min(...work.notes.map(n => n.pitch))
  for (const {beat, length, pitch, velocity} of work.notes) {
    bars[Math.floor(beat / 8)].push([ms(beat % 8), ms(length), pitch - low, ms(velocity)])
  }
  return bars
}

for (let i = 1; i <= 30; i++) {
  const id = String(i).padStart(2,'0')
  const has = name => available(id + '/' + name)
  if (partial && (!has('production.json') || !has('work.json'))) continue
  const work = JSON.parse(read(id + '/work.json'))
  const meta = JSON.parse(read(id + '/production.json'))
  const files = ['song.mp3', 'lyrics.lrc', 'lyrics.txt', 'score.mid', 'score.musicxml'].filter(has)
  // file:// pages have opaque origins in Chromium. A bare download link to
  // a sibling text file would navigate away from the player. Inline only the
  // four small companion files and keep audio streamed directly from disk.
  const copies = Object.fromEntries(files.filter(file => file !== 'song.mp3').map(file =>
    [file, fs.readFileSync(new URL(id + '/' + file, root)).toString('base64')]))
  assert.equal(meta.id, id)
  assert.equal(work.mood.drawMode, i > 15 ? 'waveform' : 'state')
  assert(meta.cues.length && meta.cues.every((c,j) => !j || c.at > meta.cues[j-1].at))
  assert.equal(meta.cues.map(c => c.text).join(''), work.words.map(w => w.text.trim()).join(''))
  if (!partial) assert.equal(files.length, 5, id + ' is missing a finished file')
  tracks.push({
    id, title:work.title, scene:work.prompt, key:work.key, bpm:work.bpm, voice:work.vocal.voiceName,
    duration:work.vocal.durationMs / 1000, files, copies,
    source:files.includes('song.mp3') ? 'song.mp3' : has('raw.wav') ? 'raw.wav' : null,
    sections:work.sections.map(s => [ms(s.start * 60 / work.bpm), s.role]),
    lines:syncLines(work, meta.cues), phrases:phrases(work), ...makeCurve(work.mood)
  })
}

assert(tracks.length, 'No scores found in outputs/afterhours')
const json = JSON.stringify(tracks).replaceAll('<', '\\u003c')
const template = fs.readFileSync(new URL('./player.html', import.meta.url), 'utf8')
const html = template.replace('<!-- TRACKS -->', () => json)
fs.writeFileSync(new URL('index.html', root), html)
console.log('outputs/afterhours/index.html', tracks.length, 'tracks,',
  tracks.filter(t => t.source === 'song.mp3').length, 'masters,',
  tracks.reduce((n,t) => n + t.lines.length, 0), 'timed lines')
