<template>
  <div class="shell" :style="{ '--app-color': channel.color, '--app-glow': channel.glow }">
    <div class="shell__bg" aria-hidden="true" />
    <header class="shell__top">
      <span class="shell__codename glow">{{ codename }}</span>
      <span class="shell__freq">FREQ {{ channel.freq }}</span>
    </header>
    <main class="shell__center">
      <CenterGate :color="channel.color" @enter="invitation = ''; $emit('enter')" />
      <p class="shell__hint">{{ invitation ? '受邀进入 ' + invitation + ' · 持码可入房' : channel.hint }}</p>
    </main>
    <footer class="shell__status">
      <span class="shell__online">● STANDBY</span>
      <span class="shell__clock">{{ clock }}</span>
      <span class="shell__actions">
        <button class="shell__botdeck" @click="$emit('botdeck')">🤖 BOT DECK</button>
        <button class="shell__reshuffle" @click="$emit('reshuffle')">🔀 RESHUFFLE</button>
      </span>
    </footer>
  </div>
</template>

<script>
import CenterGate from './CenterGate.vue'
import { codename } from '../theme/channels'

export default {
  name: 'ChannelShell',
  components: { CenterGate },
  props: {
    channel: { type: Object, required: true },
  },
  emits: ['enter', 'reshuffle', 'botdeck'],
  data() {
    return {
      clock: '',
      invitation: /^#room=([a-z0-9]{6})$/.exec(window.location.hash)?.[1],
      timer: null,
    }
  },
  computed: {
    codename() {
      return codename(this.channel)
    },
  },
  mounted() {
    this.tick()
    this.timer = setInterval(this.tick, 1000)
  },
  beforeUnmount() {
    if (this.timer) clearInterval(this.timer)
  },
  methods: {
    tick() {
      const d = new Date()
      const pad = (n) => String(n).padStart(2, '0')
      this.clock = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    },
  },
}
</script>

<style scoped>
.shell {
  position: relative;
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  color: var(--app-color);
}
.shell__top, .shell__status {
  display: flex;
  justify-content: space-between;
  padding: 16px 24px;
  font-size: 12px;
  letter-spacing: 2px;
  position: relative;
  z-index: 3;
}
.shell__hint { font-size: 12px; letter-spacing: .08em; opacity: .8; margin: 18px 0 0; }
.shell__center {
  flex-direction: column;
  flex: 1;
  display: flex;
  justify-content: center;
  align-items: center;
  position: relative;
  z-index: 3;
}
.shell__actions {
  display: flex;
  gap: 8px;
}
.shell__reshuffle,
.shell__botdeck {
  background: none;
  border: 1px solid var(--app-color);
  color: var(--app-color);
  font-family: var(--app-mono);
  padding: 4px 10px;
  cursor: pointer;
}
@media (max-width: 540px) {
  .shell__top, .shell__status { padding: 16px; gap: 14px 8px; letter-spacing: 1px; }
  .shell__status { flex-wrap: wrap; }
  .shell__actions { width: 100%; }
  .shell__actions button { flex: 1; padding: 10px 4px; }
}
</style>
