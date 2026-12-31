/*!
 * LUMEN · application state, transport, library and local MIDI flow
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'lumen.settings.v1';
  const DEFAULTS = Object.freeze({
    sound: 'hall',
    speed: 1,
    particles: true,
    labels: true,
    loop: false,
    volume: 0.78,
    muted: false
  });
  const PANEL_META = {
    library: { kicker: 'THE COLLECTION', title: '选择一段夜色' },
    sound: { kicker: 'THE LISTENING', title: '调校你的聆听' }
  };
  const SOUND_ORDER = ['hall', 'felt', 'crystal'];

  const byId = (id) => document.getElementById(id);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const pad2 = (value) => String(value).padStart(2, '0');
  const formatTime = (seconds) => {
    const safe = Math.max(0, Math.floor(Number(seconds) || 0));
    return `${pad2(Math.floor(safe / 60))}:${pad2(safe % 60)}`;
  };
  const hasCJK = (text) => /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(String(text || ''));
  const setRangeFill = (input, percent) => {
    input.style.setProperty('--p', `${clamp(percent, 0, 100).toFixed(2)}%`);
  };
  const lowerBound = (notes, time) => {
    let lo = 0;
    let hi = notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (notes[mid].start < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const shorten = (text, max = 26) => {
    const value = String(text || '');
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
  };

  class LumenApp {
    constructor(dom) {
      this.dom = dom;
      this.appEl = dom.app;
      this.settings = this.loadSettings();
      this.tracks = LumenDemo.build();
      this.localTracks = [];
      this.trackById = new Map(this.tracks.map((track) => [track.id, track]));
      this.track = this.tracks[0];
      this.notes = this.track.notes;
      this.currentTime = clamp(this.track.previewTime || 0, 0, this.track.duration);
      this.isPlaying = false;
      this.playedOnce = false;
      this.loop = this.settings.loop;
      this.muted = this.settings.muted;
      this.drawer = null;
      this.drawerTrigger = null;
      this.dragDepth = 0;
      this.pointer = lowerBound(this.notes, this.currentTime - 0.002);
      this.origin = { perf: 0, time: this.currentTime };
      this.lastNow = performance.now();
      this.localCounter = 0;
      this._progressPercent = -1;
      this._timeText = '';
      this._durationText = '';
      this._audioWarned = false;
      this._audioRetrying = false;
      this._preparingPlay = false;
      this._toastTimer = 0;
      this._lastFocusedElement = null;

      this.audio = new LumenAudio.PianoAudio();
      this.audio.preset = this.settings.sound;
      this.audio.volume = this.settings.volume;

      this.visualizer = new LumenVisualizer.PianoVisualizer(dom.canvas, {
        particles: this.settings.particles,
        labels: this.settings.labels
      });
      this.visualizer.setSpeed(this.settings.speed);
      this.visualizer.setTrack(this.track);

      this.buildSoundList();
      this.buildLibrary();
      this.bindEvents();
      this.syncAllUI();
      this.updateTrackHero();
      this.updatePlayStateUI();
      this.updateTransportUI(true);

      this._frame = this._frame.bind(this);
      requestAnimationFrame(this._frame);

      // Keep the falling-note field below the masthead so notes never run
      // through the track title or metadata.
      window.addEventListener('resize', () => this._syncFieldTop(), { passive: true });
      if (window.ResizeObserver && this.dom.hero && this.dom.stage) {
        this._heroResizeObserver = new ResizeObserver(() => this._syncFieldTop());
        this._heroResizeObserver.observe(this.dom.hero);
      }

      // Decode the bundled piano samples quietly in the background so the
      // first press of Play is instant, even on slower devices.
      window.setTimeout(() => {
        if (this.audio && this.audio.preload) this.audio.preload().catch(() => {});
      }, 40);

      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
          this.visualizer.refreshCaches();
          this.visualizer.resize();
          this._syncFieldTop();
        }).catch(() => {});
      }
    }

    /* --------------------------------------------------------------------
       Settings
       -------------------------------------------------------------------- */
    loadSettings() {
      const result = { ...DEFAULTS };
      let raw = null;
      try { raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (_) { raw = null; }
      if (!raw || typeof raw !== 'object') return result;
      if (raw.sound && LumenAudio.PRESETS[raw.sound]) result.sound = raw.sound;
      if (Number.isFinite(Number(raw.speed))) result.speed = clamp(Number(raw.speed), 0.65, 1.5);
      if (Number.isFinite(Number(raw.volume))) result.volume = clamp(Number(raw.volume), 0, 1);
      ['particles', 'labels', 'loop', 'muted'].forEach((key) => {
        if (typeof raw[key] === 'boolean') result[key] = raw[key];
      });
      return result;
    }

    saveSettings() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
          ...this.settings,
          loop: this.loop,
          muted: this.muted
        }));
      } catch (_) { /* private mode or full storage — settings simply stay in memory */ }
    }

    get effectiveVolume() {
      return this.muted ? 0 : this.settings.volume;
    }

    syncAllUI() {
      this.audio.setPreset(this.settings.sound);
      this.audio.setVolume(this.effectiveVolume);
      this.visualizer.setSpeed(this.settings.speed);
      this.visualizer.setOptions({ particles: this.settings.particles, labels: this.settings.labels });

      this.syncLoopUI();
      this.syncVolumeUI();
      this.syncDetailsUI();
      this.syncSpeedUI();
      this.syncSoundUI();
      if (this.dom.resetSettings) this.dom.resetSettings.hidden = this.drawer !== 'sound';
    }

    syncLoopUI() {
      this.dom.loopBtn.classList.toggle('is-active', this.loop);
      this.dom.loopBtn.setAttribute('aria-pressed', String(this.loop));
      this.dom.loopToggle.checked = this.loop;
      this.dom.loopToggle.setAttribute('aria-checked', String(this.loop));
    }

    syncVolumeUI() {
      const percent = clamp(this.settings.volume, 0, 1) * 100;
      this.dom.volumeRange.value = String(Math.round(percent));
      setRangeFill(this.dom.volumeRange, percent);
      this.dom.volumeRange.setAttribute('aria-valuetext', `${Math.round(percent)}%`);
      const silent = this.muted || this.settings.volume === 0;
      this.appEl.classList.toggle('is-muted', silent);
      this.dom.muteBtn.setAttribute('aria-label', silent ? '取消静音' : '静音');
      this.dom.muteBtn.title = `${silent ? '取消静音' : '静音'}（M）`;
      this.audio.setVolume(this.effectiveVolume);
    }

    syncDetailsUI() {
      this.dom.particlesToggle.checked = !!this.settings.particles;
      this.dom.particlesToggle.setAttribute('aria-checked', String(!!this.settings.particles));
      this.dom.labelsToggle.checked = !!this.settings.labels;
      this.dom.labelsToggle.setAttribute('aria-checked', String(!!this.settings.labels));
    }

    syncSpeedUI() {
      const value = clamp(Number(this.settings.speed) || 1, 0.65, 1.5);
      this.dom.speedRange.value = String(value);
      setRangeFill(this.dom.speedRange, ((value - 0.65) / (1.5 - 0.65)) * 100);
      this.dom.speedValue.textContent = `${value.toFixed(2)}×`;
      this.dom.speedRange.setAttribute('aria-valuetext', `下落速度 ${value.toFixed(2)} 倍`);
    }

    syncSoundUI() {
      const preset = this.audio.presetInfo;
      this.dom.soundLabel.textContent = preset.name;
      this.dom.soundBtn.setAttribute('aria-label', `调整音色与画面，当前音色：${preset.name}`);
      this.dom.soundList.querySelectorAll('.sound-card').forEach((card) => {
        const selected = card.dataset.sound === this.settings.sound;
        card.classList.toggle('is-selected', selected);
        card.setAttribute('aria-checked', String(selected));
        card.tabIndex = selected ? 0 : -1;
      });
    }

    setLoop(value) {
      const next = !!value;
      if (this.loop === next) return;
      this.loop = next;
      this.settings.loop = next;
      this.syncLoopUI();
      this.saveSettings();
    }

    toggleLoop() {
      this.setLoop(!this.loop);
      this.showToast(this.loop ? '循环播放已开启' : '循环播放已关闭', 'info', 1700);
    }

    toggleMute() {
      if (!this.muted && this.settings.volume === 0) {
        this.settings.volume = 0.6;
        this.muted = false;
      } else {
        this.muted = !this.muted;
      }
      this.settings.muted = this.muted;
      this.syncVolumeUI();
      this.dom.volumeRange.value = String(Math.round(this.settings.volume * 100));
      setRangeFill(this.dom.volumeRange, this.settings.volume * 100);
      this.saveSettings();
    }

    setParticles(value) {
      this.settings.particles = !!value;
      this.visualizer.setOptions({ particles: this.settings.particles });
      this.syncDetailsUI();
      this.saveSettings();
    }

    setLabels(value) {
      this.settings.labels = !!value;
      this.visualizer.setOptions({ labels: this.settings.labels });
      this.syncDetailsUI();
      this.saveSettings();
    }

    selectSound(id, notify = true) {
      if (!LumenAudio.PRESETS[id]) return;
      this.settings.sound = id;
      this.audio.setPreset(id);
      this.syncSoundUI();
      this.saveSettings();
      if (notify) this.showToast(`音色已切换 · ${this.audio.presetInfo.name}`, 'info', 2000);
    }

    resetSettings() {
      this.settings = { ...DEFAULTS };
      this.loop = this.settings.loop;
      this.muted = this.settings.muted;
      this.syncAllUI();
      this.saveSettings();
      this.showToast('已恢复默认设置', 'info', 2000);
    }

    /* --------------------------------------------------------------------
       Library / sound drawer content
       -------------------------------------------------------------------- */
    buildSoundList() {
      const list = this.dom.soundList;
      list.replaceChildren();
      SOUND_ORDER.forEach((id) => {
        const preset = LumenAudio.PRESETS[id];
        if (!preset) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sound-card';
        button.dataset.sound = id;
        button.setAttribute('role', 'radio');
        button.setAttribute('aria-checked', String(id === this.settings.sound));
        button.setAttribute('aria-label', `${preset.name}，${preset.english}。${preset.description}`);

        const indicator = document.createElement('span');
        indicator.className = 'sound-card__indicator';
        indicator.setAttribute('aria-hidden', 'true');

        const copy = document.createElement('span');
        copy.className = 'sound-card__copy';
        const name = document.createElement('span');
        name.className = 'sound-card__name';
        name.appendChild(document.createTextNode(preset.name));
        const english = document.createElement('em');
        english.textContent = preset.english;
        name.appendChild(english);
        const desc = document.createElement('span');
        desc.className = 'sound-card__desc';
        desc.textContent = preset.description;
        copy.append(name, desc);
        button.append(indicator, copy);
        button.addEventListener('click', () => this.selectSound(id, true));
        list.appendChild(button);
      });
    }

    makeTrackCard(track, index, isLocal) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'track-card';
      card.dataset.trackId = track.id;

      const number = document.createElement('span');
      number.className = 'track-card__num';
      number.setAttribute('aria-hidden', 'true');
      number.textContent = pad2(index + 1);

      const copy = document.createElement('span');
      copy.className = 'track-card__copy';
      const title = document.createElement('span');
      title.className = 'track-card__title';
      if (!isLocal && track.titleHtml) title.innerHTML = track.titleHtml;
      else title.textContent = track.title;
      if (hasCJK(track.title)) title.classList.add('is-cjk');

      const zh = document.createElement('span');
      zh.className = 'track-card__zh';
      zh.textContent = track.subtitle || (isLocal ? '本地导入' : '原创作品');

      const meta = document.createElement('span');
      meta.className = 'track-card__meta';
      const metaItems = isLocal
        ? ['LOCAL MIDI', `${track.bpm} BPM`, formatTime(track.duration)]
        : ['ORIGINAL', `${track.bpm} BPM`, formatTime(track.duration)];
      metaItems.forEach((text) => {
        const item = document.createElement('span');
        item.textContent = text;
        meta.appendChild(item);
      });

      const desc = document.createElement('span');
      desc.className = 'track-card__desc';
      desc.textContent = track.description || `${track.noteCount} 个音符`;
      copy.append(title, zh, meta, desc);

      const go = document.createElement('span');
      go.className = 'track-card__go';
      go.setAttribute('aria-hidden', 'true');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'icon');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', '#i-arrow');
      svg.appendChild(use);
      const eq = document.createElement('span');
      eq.className = 'track-card__eq';
      for (let i = 0; i < 3; i++) eq.appendChild(document.createElement('i'));
      go.append(svg, eq);

      card.append(number, copy, go);
      card.setAttribute('aria-label', `播放 ${track.title}${track.subtitle ? `，${track.subtitle}` : ''}`);
      card.addEventListener('click', () => {
        this.selectTrack(track, { autoplay: true, startAt: 0 });
      });
      return card;
    }

    buildLibrary() {
      this.dom.libraryList.replaceChildren();
      this.tracks.forEach((track, index) => {
        this.dom.libraryList.appendChild(this.makeTrackCard(track, index, false));
      });
      this.dom.localList.replaceChildren();
      if (this.localTracks.length) {
        this.dom.localSection.hidden = false;
        this.localTracks.forEach((track, index) => {
          this.dom.localList.appendChild(this.makeTrackCard(track, index, true));
        });
      } else {
        this.dom.localSection.hidden = true;
      }
      this.refreshLibraryActive();
    }

    refreshLibraryActive() {
      const id = this.track ? this.track.id : '';
      this.dom.app.querySelectorAll('.track-card').forEach((card) => {
        const active = card.dataset.trackId === id;
        card.classList.toggle('is-active', active);
        if (active) card.setAttribute('aria-current', 'true');
        else card.removeAttribute('aria-current');
      });
    }

    /* --------------------------------------------------------------------
       Track selection and MIDI import
       -------------------------------------------------------------------- */
    _syncFieldTop() {
      if (!this.visualizer || typeof this.visualizer.setFieldTop !== 'function') return;
      if (!this.dom.stage || !this.dom.hero) return;
      const stageRect = this.dom.stage.getBoundingClientRect();
      const heroRect = this.dom.hero.getBoundingClientRect();
      if (!stageRect.height) return;
      const top = Math.max(0, Math.min(stageRect.height * 0.5, Math.ceil(heroRect.bottom - stageRect.top + 16)));
      this.visualizer.setFieldTop(top);
    }

    updateTrackHero() {
      const track = this.track;
      const titleEl = this.dom.trackTitle;
      titleEl.classList.remove('is-long', 'is-cjk');
      if (track.titleHtml) titleEl.innerHTML = track.titleHtml;
      else titleEl.textContent = track.title;
      titleEl.title = track.title || '';
      const cjk = hasCJK(track.title);
      if (cjk) titleEl.classList.add('is-cjk');
      const threshold = cjk ? 14 : 26;
      if (String(track.title || '').length > threshold) titleEl.classList.add('is-long');

      this.dom.trackSubtitle.textContent = track.subtitle || '';
      this.dom.trackKicker.textContent = track.isBuiltin
        ? `NO. ${pad2(this.tracks.indexOf(track) + 1)} · ${(track.kicker || 'LUMEN ORIGINAL').toUpperCase()}`
        : `LOCAL MIDI · ${track.noteCount} NOTES`;
      this.dom.metaKey.textContent = track.keyName || '—';
      this.dom.metaTempo.textContent = `${track.bpm || 72} BPM`;
      this.dom.metaMeter.textContent = track.timeSigText || '4/4';
      this.dom.canvas.setAttribute('aria-label', `《${track.title}》的钢琴音符瀑布：${track.noteCount} 个音符随旋律落下，并在琴键上亮起。`);
      this._syncFieldTop();
    }

    selectTrack(track, options = {}) {
      const { autoplay = false, startAt = null, closeDrawer = true } = options;
      if (!track) return;
      if (closeDrawer) this.closeDrawer();
      if (this.isPlaying) {
        this.isPlaying = false;
        this.audio.stopAll(0.08);
      }
      this.track = track;
      this.notes = track.notes;
      this.currentTime = clamp(
        startAt == null ? (track.previewTime || 0) : startAt,
        0,
        track.duration
      );
      this.pointer = lowerBound(this.notes, this.currentTime - 0.002);
      this.visualizer.setTrack(track);
      this.updateTrackHero();
      this.refreshLibraryActive();
      this.updatePlayStateUI();
      this.updateTransportUI(true);
      if (autoplay) this.play();
    }

    openFilePicker() {
      this.dom.fileInput.value = '';
      this.dom.fileInput.click();
    }

    async handleFile(file) {
      if (!file) return;
      const name = file.name || '未命名文件';
      if (!/\.(mid|midi)$/i.test(name) && !/midi/i.test(file.type || '')) {
        this.showToast('请选择 .mid 或 .midi 格式的 MIDI 文件。', 'error', 3600);
        return;
      }
      if (file.size > 20 * 1024 * 1024) {
        this.showToast('这份 MIDI 超过 20 MB，暂时无法载入。', 'error', 3600);
        return;
      }

      this.showToast('正在解读你的乐谱…', 'info', 8000);
      try {
        // Let the toast paint before a potentially large file is parsed.
        await new Promise((resolve) => window.setTimeout(resolve, 40));
        const buffer = await file.arrayBuffer();
        const parsed = LumenMidi.parse(buffer, name);
        this.localCounter += 1;
        const now = Date.now();
        const track = {
          id: `local-${now}-${this.localCounter}`,
          title: parsed.title,
          subtitle: '本地导入',
          composer: parsed.metaTitle || '本地导入',
          kicker: 'Local MIDI',
          bpm: parsed.bpm,
          keyName: parsed.keyName,
          timeSigText: parsed.timeSigText,
          timeNumerator: parsed.timeSignature.numerator,
          beatsPerBar: parsed.timeSignature.numerator,
          description: `${parsed.noteCount} 个音符 · 已于本机解析完成`,
          mood: 'LOCAL MIDI',
          notes: parsed.notes,
          duration: parsed.duration,
          noteCount: parsed.noteCount,
          previewTime: 0,
          isBuiltin: false,
          isMidi: true,
          format: parsed.format,
          trackCount: parsed.trackCount
        };
        this.localTracks.unshift(track);
        this.trackById.set(track.id, track);
        this.buildLibrary();
        this.selectTrack(track, { autoplay: true, startAt: 0 });
        this.showToast(`已载入《${shorten(parsed.title, 28)}》 · ${parsed.noteCount} 个音符`, 'success', 3800);
      } catch (error) {
        console.warn('[LUMEN] MIDI import failed:', error);
        this.showToast(error && error.message ? error.message : '无法解读这份 MIDI，请确认文件有效。', 'error', 4400);
      }
    }

    /* --------------------------------------------------------------------
       Playback engine / transport
       -------------------------------------------------------------------- */
    getTrackTime(now = performance.now()) {
      if (!this.isPlaying) return this.currentTime;
      const elapsed = Math.max(0, now - this.origin.perf) / 1000;
      return clamp(this.origin.time + elapsed, 0, this.track.duration);
    }

    scheduleUpTo(trackTime) {
      if (!this.isPlaying || !this.audio.running) return;
      const ctx = this.audio.ctx;
      const notes = this.notes;
      const horizon = Math.min(trackTime + 0.28, this.track.duration + 0.25);
      let guard = 0;
      while (this.pointer < notes.length && notes[this.pointer].start <= horizon && guard < 220) {
        const note = notes[this.pointer++];
        guard += 1;
        if (note.start < trackTime - 0.09) continue;
        const when = ctx.currentTime + Math.max(0, note.start - trackTime) + 0.008;
        this.audio.scheduleNote(note.midi, note.velocity, when, note.duration);
      }
    }

    async play() {
      if (this.isPlaying || this._preparingPlay) return;
      if (!this.audio.running && !this.audio.samplesReady) {
        this._preparingPlay = true;
        this.appEl.classList.add('is-preparing');
        try { await this.audio.preload(); } catch (_) { /* fallback synth remains available */ }
        this._preparingPlay = false;
        this.appEl.classList.remove('is-preparing');
      }
      if (this.isPlaying) return;
      this.audio.stopAll(0.04);
      const duration = this.track.duration;
      if (this.currentTime >= duration - 0.03) this.currentTime = 0;
      this.playedOnce = true;
      this.isPlaying = true;
      this.origin = { perf: performance.now(), time: this.currentTime };
      this.pointer = lowerBound(this.notes, this.currentTime - 0.002);
      this.updatePlayStateUI();
      this.updateTransportUI(true);
      try {
        const running = await this.audio.resume();
        if (!this.isPlaying) return;
        if (running) {
          this.scheduleUpTo(this.getTrackTime() + 0.26);
        } else if (!this._audioWarned) {
          this._audioWarned = true;
          this.showToast('声音尚未获得播放许可，轻触页面任意处即可开启声音。', 'info', 3800);
        }
      } catch (error) {
        console.warn('[LUMEN] Audio unavailable:', error);
        if (!this._audioWarned) {
          this._audioWarned = true;
          this.showToast('当前浏览器无法开启钢琴音色，已切换为无声演奏。', 'error', 4000);
        }
      }
    }

    pause() {
      if (!this.isPlaying) return;
      this.currentTime = this.getTrackTime();
      this.isPlaying = false;
      this.audio.stopAll(0.09);
      this.updatePlayStateUI();
      this.updateTransportUI(true);
    }

    togglePlayback() {
      if (this.isPlaying) this.pause();
      else this.play();
    }

    seekTo(time) {
      const next = clamp(Number(time) || 0, 0, this.track.duration);
      this.currentTime = next;
      if (this.isPlaying) {
        this.origin = { perf: performance.now(), time: next };
        this.pointer = lowerBound(this.notes, next - 0.002);
        this.audio.stopAll(0.035);
      }
      this.updatePlayStateUI();
      this.updateTransportUI(true);
    }

    seekBy(delta) {
      this.seekTo(this.getTrackTime() + delta);
    }

    retryAudioOnGesture() {
      if (!this.isPlaying || this.audio.running || this._audioRetrying) return;
      this._audioRetrying = true;
      this.audio.resume().then((running) => {
        this._audioRetrying = false;
        if (running && this.isPlaying) {
          this.pointer = Math.max(this.pointer, lowerBound(this.notes, this.getTrackTime() - 0.001));
          this.scheduleUpTo(this.getTrackTime() + 0.26);
        }
      }).catch(() => { this._audioRetrying = false; });
    }

    updatePlayStateUI() {
      const atEnd = !this.isPlaying && this.currentTime >= this.track.duration - 0.03;
      this.appEl.classList.toggle('is-playing', this.isPlaying);
      this.appEl.dataset.state = this.isPlaying ? 'playing' : 'paused';
      this.dom.playBtn.setAttribute('aria-label', this.isPlaying ? '暂停' : atEnd ? '重新播放' : '播放');
      this.dom.playBtn.title = this.isPlaying ? '暂停（空格）' : '播放（空格）';
      this.dom.listenCue.classList.toggle('is-hidden', this.playedOnce || this.isPlaying);
    }

    updateTransportUI(force = false) {
      const time = this.getTrackTime();
      const duration = Math.max(0.01, this.track.duration);
      const ratio = clamp(time / duration, 0, 1);
      const percent = ratio * 100;
      const value = Math.round(ratio * 10000);
      if (force || this.dom.progressRange.value !== String(value)) {
        this.dom.progressRange.value = String(value);
      }
      if (force || Math.abs(percent - this._progressPercent) > 0.004) {
        setRangeFill(this.dom.progressRange, percent);
        this.dom.progressRange.setAttribute('aria-valuetext', `${formatTime(time)} / ${formatTime(duration)}`);
        this._progressPercent = percent;
      }
      const timeText = formatTime(time);
      if (force || timeText !== this._timeText) {
        this.dom.currentTime.textContent = timeText;
        this._timeText = timeText;
      }
      const durationText = formatTime(duration);
      if (force || durationText !== this._durationText) {
        this.dom.durationTime.textContent = durationText;
        this._durationText = durationText;
      }
    }

    _frame(now) {
      this.lastNow = now;
      if (this.isPlaying) {
        const duration = this.track.duration;
        const elapsed = Math.max(0, now - this.origin.perf) / 1000;
        let time = this.origin.time + elapsed;
        if (time >= duration) {
          if (this.loop) {
            this.audio.stopAll(0.04);
            this.currentTime = 0;
            this.origin = { perf: performance.now(), time: 0 };
            this.pointer = lowerBound(this.notes, -0.002);
            this.scheduleUpTo(0.26);
            time = 0;
          } else {
            this.currentTime = duration;
            this.isPlaying = false;
            this.audio.stopAll(0.22);
            this.updatePlayStateUI();
            this.updateTransportUI(true);
          }
        } else {
          this.currentTime = time;
          this.scheduleUpTo(time);
        }
      }
      const renderTime = this.isPlaying ? this.getTrackTime(now) : this.currentTime;
      this.visualizer.render(renderTime, now);
      this.updateTransportUI();
      requestAnimationFrame(this._frame);
    }

    /* --------------------------------------------------------------------
       Drawer
       -------------------------------------------------------------------- */
    openDrawer(panel, trigger) {
      if (!PANEL_META[panel]) return;
      this.drawerTrigger = trigger || document.activeElement;
      this.drawer = panel;
      const meta = PANEL_META[panel];
      this.dom.drawerKicker.textContent = meta.kicker;
      this.dom.drawerTitle.textContent = meta.title;
      this.dom.panelLibrary.hidden = panel !== 'library';
      this.dom.panelSound.hidden = panel !== 'sound';
      this.dom.drawerBody.scrollTop = 0;
      this.dom.resetSettings.hidden = panel !== 'sound';
      this.dom.drawerLayer.classList.add('is-open');
      this.dom.drawerLayer.setAttribute('aria-hidden', 'false');
      if (panel === 'library') this.refreshLibraryActive();
      if (panel === 'sound') {
        this.syncLoopUI();
        this.syncVolumeUI();
        this.syncDetailsUI();
        this.syncSpeedUI();
        this.syncSoundUI();
      }
      window.setTimeout(() => {
        if (this.drawer) this.dom.drawerClose.focus({ preventScroll: true });
      }, 80);
    }

    closeDrawer() {
      if (!this.drawer) return;
      const trigger = this.drawerTrigger;
      this.drawer = null;
      this.drawerTrigger = null;
      this.dom.drawerLayer.classList.remove('is-open');
      this.dom.drawerLayer.setAttribute('aria-hidden', 'true');
      this.dom.resetSettings.hidden = true;
      if (trigger && typeof trigger.focus === 'function' && document.contains(trigger) && trigger.getClientRects().length) {
        window.setTimeout(() => {
          if (!this.drawer) trigger.focus({ preventScroll: true });
        }, 30);
      }
    }

    trapFocus(event) {
      const root = this.dom.drawer;
      const focusable = Array.from(root.querySelectorAll(
        'button, a[href], input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])'
      )).filter((el) => !el.disabled && !el.closest('[hidden]') && el.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!root.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }

    /* --------------------------------------------------------------------
       Toast, fullscreen, drag & drop
       -------------------------------------------------------------------- */
    showToast(message, tone = 'info', duration = 3200) {
      const toast = this.dom.toast;
      toast.replaceChildren();
      const dot = document.createElement('span');
      dot.className = 'toast__dot';
      dot.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.className = 'toast__text';
      text.textContent = message;
      toast.append(dot, text);
      toast.classList.toggle('is-error', tone === 'error');
      toast.classList.add('is-visible');
      window.clearTimeout(this._toastTimer);
      this._toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), duration);
    }

    async toggleFullscreen() {
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen();
        } else if (this.appEl.requestFullscreen) {
          await this.appEl.requestFullscreen();
        } else {
          this.showToast('当前浏览器不支持全屏，请使用浏览器菜单进入全屏。', 'info', 3000);
        }
      } catch (_) {
        this.showToast('无法进入全屏，请使用浏览器菜单尝试。', 'error', 3000);
      }
    }

    updateFullscreenUI() {
      const full = !!document.fullscreenElement;
      this.dom.fullscreenBtn.setAttribute('aria-label', full ? '退出全屏' : '全屏放映');
      this.dom.fullscreenBtn.title = full ? '退出全屏（F）' : '全屏放映（F）';
    }

    isFileDrag(event) {
      const dt = event.dataTransfer;
      if (!dt) return false;
      const types = Array.from(dt.types || []);
      return types.includes('Files');
    }

    showDropOverlay(visible) {
      this.dom.dropOverlay.classList.toggle('is-visible', visible);
      this.dom.dropOverlay.setAttribute('aria-hidden', String(!visible));
    }

    /* --------------------------------------------------------------------
       Events
       -------------------------------------------------------------------- */
    bindEvents() {
      const d = this.dom;
      d.playBtn.addEventListener('click', () => this.togglePlayback());
      d.listenCue.addEventListener('click', () => { if (!this.isPlaying) this.play(); });
      d.backBtn.addEventListener('click', () => this.seekBy(-10));
      d.forwardBtn.addEventListener('click', () => this.seekBy(10));
      d.loopBtn.addEventListener('click', () => this.toggleLoop());
      d.muteBtn.addEventListener('click', () => this.toggleMute());
      d.soundBtn.addEventListener('click', () => this.openDrawer('sound', d.soundBtn));
      d.libraryBtn.addEventListener('click', () => this.openDrawer('library', d.libraryBtn));
      d.importBtn.addEventListener('click', () => this.openFilePicker());
      d.drawerImportBtn.addEventListener('click', () => this.openFilePicker());
      d.brandHome.addEventListener('click', () => this.closeDrawer());
      d.fullscreenBtn.addEventListener('click', () => this.toggleFullscreen());
      d.drawerClose.addEventListener('click', () => this.closeDrawer());
      d.drawerScrim.addEventListener('click', () => this.closeDrawer());
      d.app.querySelectorAll('[data-open-drawer]').forEach((button) => {
        button.addEventListener('click', () => this.openDrawer(button.dataset.openDrawer, button));
      });

      d.fileInput.addEventListener('change', (event) => {
        const input = event.currentTarget;
        const file = input.files && input.files[0];
        input.value = '';
        if (file) this.handleFile(file);
      });

      d.progressRange.addEventListener('input', (event) => {
        const ratio = Number(event.currentTarget.value) / 10000;
        this.seekTo(ratio * this.track.duration);
      });
      d.volumeRange.addEventListener('input', (event) => {
        this.settings.volume = clamp(Number(event.currentTarget.value) / 100, 0, 1);
        if (this.settings.volume > 0) this.muted = false;
        this.settings.muted = this.muted;
        this.syncVolumeUI();
        this.saveSettings();
      });
      d.speedRange.addEventListener('input', (event) => {
        this.settings.speed = clamp(Number(event.currentTarget.value), 0.65, 1.5);
        this.visualizer.setSpeed(this.settings.speed);
        this.syncSpeedUI();
        this.saveSettings();
      });
      d.loopToggle.addEventListener('change', (event) => this.setLoop(event.currentTarget.checked));
      d.particlesToggle.addEventListener('change', (event) => this.setParticles(event.currentTarget.checked));
      d.labelsToggle.addEventListener('change', (event) => this.setLabels(event.currentTarget.checked));
      d.resetSettings.addEventListener('click', () => this.resetSettings());

      document.addEventListener('keydown', (event) => this.handleKeydown(event));
      document.addEventListener('fullscreenchange', () => this.updateFullscreenUI());
      document.addEventListener('visibilitychange', () => {
        if (document.hidden && this.isPlaying) this.pause();
      });
      window.addEventListener('pointerdown', () => this.retryAudioOnGesture(), { passive: true });

      window.addEventListener('dragenter', (event) => {
        if (!this.isFileDrag(event)) return;
        event.preventDefault();
        this.dragDepth += 1;
        this.showDropOverlay(true);
      });
      window.addEventListener('dragover', (event) => {
        if (!this.isFileDrag(event)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      });
      window.addEventListener('dragleave', (event) => {
        if (!this.isFileDrag(event)) return;
        this.dragDepth = Math.max(0, this.dragDepth - 1);
        if (this.dragDepth === 0) this.showDropOverlay(false);
      });
      window.addEventListener('drop', (event) => {
        if (!this.isFileDrag(event)) return;
        event.preventDefault();
        this.dragDepth = 0;
        this.showDropOverlay(false);
        const files = event.dataTransfer && event.dataTransfer.files;
        if (files && files.length) {
          if (files.length > 1) this.showToast('一次载入一份乐谱，将使用第一份文件。', 'info', 2800);
          this.handleFile(files[0]);
        }
      });
    }

    handleKeydown(event) {
      const key = event.key;
      if (key === 'Escape' && this.drawer) {
        event.preventDefault();
        this.closeDrawer();
        return;
      }
      if (this.drawer && key === 'Tab') {
        this.trapFocus(event);
        return;
      }
      const target = event.target;
      const tag = target && target.tagName ? target.tagName : '';
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (target && target.isContentEditable)) return;
      const onControl = target && target.closest && target.closest('button, a');
      if (event.code === 'Space') {
        if (onControl) return;
        event.preventDefault();
        if (!event.repeat) this.togglePlayback();
        return;
      }
      if (key === 'ArrowLeft') {
        event.preventDefault();
        if (!event.repeat) this.seekBy(-10);
        return;
      }
      if (key === 'ArrowRight') {
        event.preventDefault();
        if (!event.repeat) this.seekBy(10);
        return;
      }
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      const lower = key.toLowerCase();
      if (lower === 'l') this.toggleLoop();
      else if (lower === 'm') this.toggleMute();
      else if (lower === 'f') this.toggleFullscreen();
    }
  }

  function boot() {
    const dom = {
      app: byId('app'),
      canvas: byId('stageCanvas'),
      stage: byId('mainStage'),
      hero: document.querySelector('.hero'),
      playBtn: byId('playBtn'),
      backBtn: byId('backBtn'),
      forwardBtn: byId('forwardBtn'),
      loopBtn: byId('loopBtn'),
      muteBtn: byId('muteBtn'),
      soundBtn: byId('soundBtn'),
      libraryBtn: byId('libraryBtn'),
      importBtn: byId('importBtn'),
      drawerImportBtn: byId('drawerImportBtn'),
      fullscreenBtn: byId('fullscreenBtn'),
      brandHome: byId('brandHome'),
      listenCue: byId('listenCue'),
      progressRange: byId('progressRange'),
      volumeRange: byId('volumeRange'),
      currentTime: byId('currentTime'),
      durationTime: byId('durationTime'),
      soundLabel: byId('soundLabel'),
      trackKicker: byId('trackKicker'),
      trackTitle: byId('trackTitle'),
      trackSubtitle: byId('trackSubtitle'),
      metaKey: byId('metaKey'),
      metaTempo: byId('metaTempo'),
      metaMeter: byId('metaMeter'),
      drawerLayer: byId('drawerLayer'),
      drawer: byId('drawer'),
      drawerScrim: byId('drawerScrim'),
      drawerClose: byId('drawerClose'),
      drawerKicker: byId('drawerKicker'),
      drawerTitle: byId('drawerTitle'),
      drawerBody: byId('drawerBody'),
      panelLibrary: byId('panelLibrary'),
      panelSound: byId('panelSound'),
      libraryList: byId('libraryList'),
      localSection: byId('localSection'),
      localList: byId('localList'),
      soundList: byId('soundList'),
      speedRange: byId('speedRange'),
      speedValue: byId('speedValue'),
      loopToggle: byId('loopToggle'),
      particlesToggle: byId('particlesToggle'),
      labelsToggle: byId('labelsToggle'),
      resetSettings: byId('resetSettings'),
      dropOverlay: byId('dropOverlay'),
      toast: byId('toast'),
      fileInput: byId('fileInput')
    };
    window.lumenApp = new LumenApp(dom);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
