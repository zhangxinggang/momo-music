<script setup lang="ts">
import { ref, watch } from "vue";
import PlaybackSeek from "./PlaybackSeek.vue";

const props=defineProps<{ audio: HTMLAudioElement }>();
const position=ref(0),duration=ref(0);
watch(()=>props.audio,(audio,_,cleanup)=>{
  function update(){
    position.value=audio.currentTime;
    duration.value=Number.isFinite(audio.duration) ? audio.duration : 0;
  }
  const events=["timeupdate","durationchange","seeked"];
  update();
  for(const event of events)audio.addEventListener(event,update);
  cleanup(()=>{ for(const event of events)audio.removeEventListener(event,update); });
},{immediate:true});
</script>
<template>
  <PlaybackSeek :position="position" :duration="duration" label="试听进度" @seek="audio.currentTime=$event" />
</template>
