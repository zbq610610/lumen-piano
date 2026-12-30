/*!
 * LUMEN · built-in original miniatures
 * Three small neoclassical pieces composed as note data so the experience
 * works immediately, with no audio downloads and no licensing worries.
 */
(function (global) {
  'use strict';

  const NOTE_INDEX = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const ARP_8 = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5];
  const ARP_WALTZ = [0.45, 0.9, 1.35, 1.8, 2.25];

  function noteToMidi(name) {
    const match = /^([A-G])([b#]?)(-?\d)$/.exec(name);
    if (!match) throw new Error(`Invalid note name: ${name}`);
    const base = NOTE_INDEX[match[1]];
    const accidental = match[2] === 'b' ? -1 : match[2] === '#' ? 1 : 0;
    return 12 * (Number(match[3]) + 1) + base + accidental;
  }

  const CHORDS = {
    // ── Nocturne in D♭ ────────────────────────────────────────────────
    Db: { bass: 'Db2', arp: ['Ab2', 'F3', 'C4', 'Eb4', 'Ab4', 'Eb4', 'C4', 'F3'] },
    Bbm: { bass: 'Bb1', arp: ['F2', 'F3', 'Db4', 'Ab4', 'C5', 'Ab4', 'Db4', 'F3'] },
    Gb: { bass: 'Gb2', arp: ['Db3', 'Ab3', 'Db4', 'F4', 'Ab4', 'F4', 'Db4', 'Ab3'] },
    AbSus: { bass: 'Ab2', arp: ['Eb3', 'Bb3', 'C4', 'F4', 'Ab4', 'F4', 'C4', 'Bb3'] },
    Ebm: { bass: 'Eb2', arp: ['Bb2', 'Gb3', 'Db4', 'F4', 'Ab4', 'F4', 'Db4', 'Gb3'] },
    Fm: { bass: 'F2', arp: ['C3', 'Ab3', 'C4', 'Eb4', 'G4', 'Eb4', 'C4', 'Ab3'] },
    Ab7: { bass: 'Ab2', arp: ['Eb3', 'Bb3', 'C4', 'Gb4', 'Ab4', 'Gb4', 'C4', 'Bb3'] },

    // ── Stillwater (3/4) ──────────────────────────────────────────────
    t2F: { bass: 'F2', arp: ['F3', 'A3', 'C4', 'E4', 'G4'], arpBeats: ARP_WALTZ },
    t2Dm: { bass: 'D2', arp: ['F3', 'A3', 'C4', 'E4', 'F4'], arpBeats: ARP_WALTZ },
    t2Bb: { bass: 'Bb1', arp: ['F3', 'A3', 'C4', 'D4', 'F4'], arpBeats: ARP_WALTZ },
    t2C: { bass: 'C2', arp: ['G3', 'Bb3', 'C4', 'D4', 'F4'], arpBeats: ARP_WALTZ },
    t2Am: { bass: 'A1', arp: ['E3', 'G3', 'A3', 'C4', 'E4'], arpBeats: ARP_WALTZ },
    t2C7: { bass: 'C2', arp: ['G3', 'Bb3', 'C4', 'E4', 'G4'], arpBeats: ARP_WALTZ },

    // ── Saudade ───────────────────────────────────────────────────────
    t3Em: { bass: 'E2', arp: ['B2', 'G3', 'D4', 'F#4', 'B4', 'F#4', 'D4', 'G3'] },
    t3C: { bass: 'C2', arp: ['G2', 'E3', 'B3', 'D4', 'G4', 'D4', 'B3', 'E3'] },
    t3G: { bass: 'G2', arp: ['D3', 'B3', 'D4', 'F#4', 'A4', 'F#4', 'D4', 'B3'] },
    t3Dfs: { bass: 'F#2', arp: ['D3', 'A3', 'D4', 'F#4', 'A4', 'F#4', 'D4', 'A3'] },
    t3Am: { bass: 'A2', arp: ['E3', 'B3', 'C4', 'E4', 'G4', 'E4', 'C4', 'B3'] },
    t3Bsus: { bass: 'B1', arp: ['F#3', 'A3', 'D4', 'E4', 'F#4', 'E4', 'D4', 'A3'] },
    t3D: { bass: 'D2', arp: ['A2', 'F#3', 'A3', 'D4', 'E4', 'D4', 'A3', 'F#3'] }
  };

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  class Arranger {
    constructor({ bpm, beatsPerBar }) {
      this.bpm = bpm;
      this.beatsPerBar = beatsPerBar;
      this.cursor = 0;
      this.notes = [];
      this.barCount = 0;
    }

    addNote(midi, start, duration, velocity) {
      const dur = Math.max(0.05, duration);
      this.notes.push({
        midi,
        start: Math.round(start * 1000) / 1000,
        end: Math.round((start + dur) * 1000) / 1000,
        duration: Math.round(dur * 1000) / 1000,
        velocity: clamp(velocity, 0.08, 0.96)
      });
    }

    addBar(bar) {
      const start = this.cursor;
      const beatSec = 60 / (bar.bpm || this.bpm);
      const beats = bar.beats || this.beatsPerBar;
      const lift = bar.lift || 0;
      const chord = bar.chord ? CHORDS[bar.chord] : null;

      if (chord) {
        const bassDur = bar.bassBeats || Math.max(0.5, beats - 0.14);
        this.addNote(
          noteToMidi(chord.bass),
          start,
          bassDur * beatSec,
          (bar.bassVel || 0.44) + lift * 0.5
        );

        const arpBeats = chord.arpBeats || ARP_8.slice(0, chord.arp.length);
        const arpDur = bar.arpDur || (chord.arpBeats ? 0.78 : 0.8);
        const shape = [0, 0.02, 0.035, 0.05, 0.065, 0.05, 0.035, 0.02];
        chord.arp.forEach((name, index) => {
          this.addNote(
            noteToMidi(name),
            start + arpBeats[index] * beatSec,
            arpDur * beatSec,
            (bar.arpVel || 0.27) + shape[index] + lift
          );
        });
      }

      if (bar.melody) {
        bar.melody.forEach(([beat, name, durationBeats, velocity]) => {
          const midi = noteToMidi(name);
          const at = start + beat * beatSec;
          const dur = durationBeats * beatSec;
          this.addNote(midi, at, dur, velocity + lift);
          if (bar.octave && durationBeats >= 0.5) {
            this.addNote(midi - 12, at + 0.012, dur, velocity * 0.26 + 0.24);
          }
        });
      }

      this.cursor = start + beats * beatSec;
      this.barCount++;
      return this;
    }

    addTail(entries, bpm) {
      const start = this.cursor;
      const beatSec = 60 / bpm;
      entries.forEach(([name, delayBeats, durationBeats, velocity]) => {
        this.addNote(
          noteToMidi(name),
          start + delayBeats * beatSec,
          durationBeats * beatSec,
          velocity
        );
      });
      return this;
    }

    finish(meta, previewTime, tail = 0.55) {
      this.notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
      this.notes.forEach((note, index) => { note.id = index; });
      const duration = Math.round((this.notes.reduce((max, note) => Math.max(max, note.end), 0) + tail) * 100) / 100;
      return {
        ...meta,
        notes: this.notes,
        duration,
        noteCount: this.notes.length,
        previewTime: Math.min(previewTime, Math.max(0, duration - 12)),
        isBuiltin: true
      };
    }
  }

  // ─────────────────────────────────────────────────────────────────────
  // 01 — Nocturne in D♭
  // ─────────────────────────────────────────────────────────────────────
  function makeNocturne() {
    const a = new Arranger({ bpm: 76, beatsPerBar: 4 });
    const A = [
      { chord: 'Db', melody: [[0, 'Ab5', 1.4, 0.64], [1.4, 'F5', 0.5, 0.52], [1.9, 'Eb5', 0.45, 0.54], [2.35, 'F5', 1.55, 0.6]] },
      { chord: 'Bbm', melody: [[0, 'Db5', 1.35, 0.61], [1.35, 'C5', 0.45, 0.52], [1.8, 'Bb4', 0.55, 0.54], [2.35, 'C5', 0.55, 0.54], [2.9, 'Eb5', 0.95, 0.59]] },
      { chord: 'Gb', melody: [[0, 'Gb5', 1.35, 0.63], [1.35, 'F5', 0.5, 0.53], [1.85, 'Db5', 0.9, 0.57], [2.75, 'Bb4', 0.55, 0.53], [3.3, 'Ab4', 0.65, 0.5]] },
      { chord: 'AbSus', melody: [[0, 'C5', 1.4, 0.59], [1.4, 'Eb5', 0.5, 0.53], [1.9, 'Ab5', 1.7, 0.62], [3.55, 'Bb5', 0.45, 0.47]] },
      { chord: 'Db', melody: [[0, 'Ab5', 1.1, 0.61], [1.1, 'Gb5', 0.45, 0.5], [1.55, 'F5', 0.5, 0.54], [2.05, 'Db5', 0.95, 0.57], [3.0, 'F5', 0.5, 0.53], [3.5, 'Ab5', 0.5, 0.55]] },
      { chord: 'Bbm', melody: [[0, 'F5', 1.0, 0.61], [1.0, 'Eb5', 0.45, 0.52], [1.5, 'Db5', 0.55, 0.54], [2.1, 'Ab4', 0.9, 0.55], [3.05, 'Db5', 0.45, 0.53], [3.5, 'F5', 0.5, 0.55]] },
      { chord: 'Ebm', melody: [[0, 'Eb5', 1.05, 0.59], [1.05, 'Gb5', 0.5, 0.54], [1.55, 'F5', 0.5, 0.53], [2.05, 'Db5', 0.95, 0.57], [3.0, 'Eb5', 0.95, 0.57]] },
      { chord: 'AbSus', melody: [[0, 'C5', 1.05, 0.57], [1.05, 'Eb5', 0.9, 0.54], [1.95, 'Ab5', 1.5, 0.6], [3.45, 'Bb5', 0.5, 0.44]] }
    ];
    const B = [
      { chord: 'Fm', melody: [[0, 'C6', 1.5, 0.67], [1.5, 'Bb5', 0.5, 0.55], [2.0, 'Ab5', 1.0, 0.59], [3.0, 'C6', 1.0, 0.61]] },
      { chord: 'Ebm', melody: [[0, 'Bb5', 1.0, 0.63], [1.0, 'Ab5', 0.5, 0.55], [1.5, 'Gb5', 0.5, 0.53], [2.0, 'Eb5', 1.5, 0.57], [3.5, 'F5', 0.5, 0.51]] },
      { chord: 'Gb', melody: [[0, 'Db6', 1.5, 0.65], [1.5, 'Bb5', 0.5, 0.55], [2.0, 'Ab5', 0.5, 0.55], [2.5, 'F5', 0.5, 0.53], [3.0, 'Gb5', 1.0, 0.57]] },
      { chord: 'AbSus', melody: [[0, 'Eb5', 1.0, 0.59], [1.0, 'F5', 0.5, 0.53], [1.5, 'Gb5', 0.5, 0.53], [2.0, 'Ab5', 1.5, 0.62], [3.5, 'Bb5', 0.5, 0.5]] },
      { chord: 'Bbm', melody: [[0, 'F5', 1.0, 0.62], [1.0, 'Db5', 1.0, 0.56], [2.0, 'Ab5', 1.0, 0.61], [3.0, 'F5', 0.5, 0.53], [3.5, 'Db5', 0.5, 0.51]] },
      { chord: 'Db', melody: [[0, 'F5', 0.5, 0.53], [0.5, 'Ab5', 0.5, 0.55], [1.0, 'C6', 1.0, 0.63], [2.0, 'Bb5', 0.5, 0.55], [2.5, 'Ab5', 0.5, 0.53], [3.0, 'F5', 1.0, 0.57]] },
      { chord: 'Ebm', melody: [[0, 'Gb5', 1.0, 0.59], [1.0, 'Bb5', 0.5, 0.55], [1.5, 'Ab5', 0.5, 0.53], [2.0, 'F5', 1.0, 0.57], [3.0, 'Eb5', 0.5, 0.52], [3.5, 'F5', 0.5, 0.53]] },
      { chord: 'Ab7', melody: [[0, 'Gb5', 0.5, 0.53], [0.5, 'F5', 0.5, 0.52], [1.0, 'Eb5', 0.5, 0.53], [1.5, 'C5', 0.5, 0.51], [2.0, 'Ab5', 1.45, 0.61], [3.5, 'Bb5', 0.5, 0.49]] }
    ];

    A.forEach((bar) => a.addBar({ ...bar, arpVel: 0.25, bassVel: 0.43 }));
    B.forEach((bar) => a.addBar({ ...bar, arpVel: 0.29, bassVel: 0.47, lift: 0.035 }));
    A.forEach((bar) => a.addBar({ ...bar, arpVel: 0.29, bassVel: 0.47, lift: 0.055, octave: true }));

    a.addTail([
      ['Db2', 0, 7.3, 0.44], ['Ab2', 0.12, 7.0, 0.34], ['Db3', 0.24, 6.8, 0.32], ['F3', 0.36, 6.5, 0.31],
      ['Ab3', 0.5, 6.25, 0.31], ['Db4', 0.64, 6.0, 0.32], ['F4', 0.8, 5.8, 0.33], ['Ab4', 0.98, 5.6, 0.34],
      ['C5', 1.16, 5.4, 0.33], ['Eb5', 1.36, 5.15, 0.32], ['Db5', 0.08, 6.7, 0.5], ['Ab5', 0.2, 6.4, 0.55],
      ['Db6', 1.65, 4.6, 0.3]
    ], 64);

    return a.finish({
      id: 'nocturne',
      title: 'Nocturne in D♭',
      titleHtml: 'Nocturne <em>in</em> D<span class="flat">♭</span>',
      subtitle: '夜之序曲',
      composer: 'Lumen Original',
      kicker: 'Lumen Original',
      bpm: 76,
      keyName: 'D♭ Major',
      timeSigText: '4/4',
      timeNumerator: 4,
      beatsPerBar: 4,
      description: '如月光落在琴键上，缓慢铺开的夜色。',
      mood: '夜曲 · 流动'
    }, 26.8);
  }

  // ─────────────────────────────────────────────────────────────────────
  // 02 — Stillwater
  // ─────────────────────────────────────────────────────────────────────
  function makeStillwater() {
    const a = new Arranger({ bpm: 56, beatsPerBar: 3 });
    const themeA = [
      { chord: 't2F', melody: [[0, 'A4', 1.2, 0.54], [1.5, 'C5', 0.65, 0.53], [2.25, 'E5', 0.7, 0.55]] },
      { chord: 't2Dm', melody: [[0, 'D5', 1.1, 0.58], [1.25, 'C5', 0.65, 0.51], [2.0, 'A4', 0.9, 0.53]] },
      { chord: 't2Bb', melody: [[0, 'F5', 1.2, 0.59], [1.4, 'D5', 0.65, 0.52], [2.1, 'C5', 0.85, 0.54]] },
      { chord: 't2C', melody: [[0, 'D5', 1.0, 0.56], [1.1, 'E5', 0.65, 0.53], [1.9, 'F5', 0.5, 0.52], [2.45, 'G5', 0.55, 0.55]] },
      { chord: 't2F', melody: [[0, 'A5', 1.3, 0.61], [1.45, 'G5', 0.65, 0.53], [2.2, 'E5', 0.8, 0.54]] },
      { chord: 't2Am', melody: [[0, 'E5', 1.15, 0.58], [1.3, 'C5', 0.65, 0.52], [2.05, 'A4', 0.9, 0.52]] },
      { chord: 't2Bb', melody: [[0, 'D5', 1.0, 0.56], [1.1, 'F5', 0.6, 0.53], [1.8, 'A5', 0.7, 0.58], [2.45, 'G5', 0.55, 0.52]] },
      { chord: 't2C7', melody: [[0, 'E5', 1.0, 0.55], [1.05, 'D5', 0.65, 0.52], [1.85, 'C5', 1.25, 0.55]] }
    ];
    const themeB = [
      { chord: 't2F', melody: [[0, 'A4', 1.2, 0.54], [1.5, 'C5', 0.65, 0.53], [2.25, 'E5', 0.7, 0.55]] },
      { chord: 't2Dm', melody: [[0, 'D5', 1.1, 0.58], [1.25, 'C5', 0.65, 0.51], [2.0, 'A4', 0.9, 0.53]] },
      { chord: 't2Bb', melody: [[0, 'F5', 1.2, 0.59], [1.4, 'D5', 0.65, 0.52], [2.1, 'C5', 0.85, 0.54]] },
      { chord: 't2C', melody: [[0, 'D5', 1.0, 0.56], [1.1, 'E5', 0.65, 0.53], [1.9, 'F5', 0.5, 0.52], [2.45, 'G5', 0.55, 0.55]] },
      { chord: 't2F', melody: [[0, 'C6', 1.1, 0.62], [1.3, 'A5', 0.65, 0.53], [2.0, 'G5', 0.85, 0.54]] },
      { chord: 't2Am', melody: [[0, 'E5', 1.05, 0.58], [1.15, 'G5', 0.6, 0.52], [1.85, 'C6', 1.1, 0.57]] },
      { chord: 't2Bb', melody: [[0, 'D6', 1.1, 0.61], [1.25, 'C6', 0.6, 0.53], [1.95, 'A5', 0.6, 0.52], [2.5, 'F5', 0.55, 0.52]] },
      { chord: 't2C7', melody: [[0, 'G5', 0.95, 0.55], [1.0, 'F5', 0.6, 0.52], [1.65, 'D5', 0.65, 0.51], [2.3, 'C5', 0.6, 0.5]] }
    ];

    themeA.forEach((bar) => a.addBar({ ...bar, arpVel: 0.25, bassVel: 0.42, arpDur: 0.74 }));
    themeB.slice(0, 4).forEach((bar) => a.addBar({ ...bar, arpVel: 0.27, bassVel: 0.44, arpDur: 0.76, octave: true, lift: 0.025 }));
    themeB.slice(4).forEach((bar) => a.addBar({ ...bar, arpVel: 0.29, bassVel: 0.46, arpDur: 0.78, octave: true, lift: 0.045 }));

    a.addTail([
      ['F2', 0, 6.6, 0.43], ['C3', 0.14, 6.3, 0.3], ['A3', 0.28, 6.05, 0.3], ['C4', 0.42, 5.85, 0.3],
      ['E4', 0.56, 5.65, 0.3], ['G4', 0.7, 5.45, 0.31], ['C5', 0.9, 5.2, 0.33], ['F5', 1.08, 5.0, 0.34],
      ['A5', 1.3, 4.75, 0.36], ['C6', 1.55, 4.45, 0.31]
    ], 52);

    return a.finish({
      id: 'stillwater',
      title: 'Stillwater',
      titleHtml: 'Still<span class="title-soft">water</span>',
      subtitle: '静水流深',
      composer: 'Lumen Original',
      kicker: 'Lumen Original',
      bpm: 56,
      keyName: 'F Major',
      timeSigText: '3/4',
      timeNumerator: 3,
      beatsPerBar: 3,
      description: '一首三拍子的慢板，像水面接住微弱的月光。',
      mood: '慢板 · 静谧'
    }, 13.35);
  }

  // ─────────────────────────────────────────────────────────────────────
  // 03 — Saudade
  // ─────────────────────────────────────────────────────────────────────
  function makeSaudade() {
    const a = new Arranger({ bpm: 72, beatsPerBar: 4 });
    const A = [
      { chord: 't3Em', melody: [[0, 'B4', 0.7, 0.55], [0.75, 'E5', 0.65, 0.55], [1.5, 'D5', 0.55, 0.51], [2.25, 'B4', 0.7, 0.53], [3.25, 'G4', 0.55, 0.5]] },
      { chord: 't3C', melody: [[0, 'E5', 0.95, 0.57], [1.25, 'D5', 0.55, 0.51], [2.0, 'B4', 0.65, 0.53], [2.75, 'G4', 0.55, 0.51], [3.35, 'A4', 0.5, 0.5]] },
      { chord: 't3G', melody: [[0, 'B4', 0.8, 0.55], [0.8, 'D5', 0.6, 0.54], [1.5, 'F#5', 0.65, 0.57], [2.25, 'E5', 0.5, 0.51], [2.8, 'D5', 0.65, 0.53], [3.5, 'B4', 0.45, 0.51]] },
      { chord: 't3Dfs', melody: [[0, 'A4', 0.9, 0.54], [1.0, 'D5', 0.65, 0.54], [1.75, 'F#5', 0.55, 0.54], [2.35, 'E5', 0.6, 0.51], [3.1, 'D5', 0.75, 0.53]] },
      { chord: 't3Em', melody: [[0, 'E5', 0.7, 0.57], [0.75, 'G5', 0.55, 0.55], [1.4, 'F#5', 0.55, 0.53], [2.0, 'E5', 0.6, 0.54], [2.75, 'D5', 0.55, 0.51], [3.35, 'B4', 0.55, 0.51]] },
      { chord: 't3C', melody: [[0, 'E5', 0.8, 0.56], [0.85, 'D5', 0.55, 0.52], [1.5, 'B4', 0.55, 0.51], [2.1, 'A4', 0.55, 0.51], [2.75, 'G4', 0.6, 0.51], [3.5, 'A4', 0.45, 0.5]] },
      { chord: 't3Am', melody: [[0, 'C5', 0.8, 0.55], [0.85, 'E5', 0.6, 0.54], [1.55, 'D5', 0.55, 0.51], [2.15, 'B4', 0.55, 0.51], [2.8, 'A4', 0.65, 0.51], [3.5, 'G4', 0.45, 0.5]] },
      { chord: 't3Bsus', melody: [[0, 'F#5', 0.85, 0.57], [1.0, 'E5', 0.55, 0.52], [1.6, 'D5', 0.6, 0.52], [2.3, 'A4', 0.6, 0.51], [3.0, 'B4', 0.85, 0.53]] }
    ];
    const B = [
      { chord: 't3C', melody: [[0, 'G5', 0.7, 0.58], [0.75, 'E5', 0.55, 0.53], [1.4, 'D5', 0.55, 0.51], [2.0, 'E5', 0.6, 0.53], [2.75, 'G5', 0.55, 0.54], [3.35, 'A5', 0.55, 0.55]] },
      { chord: 't3Dfs', melody: [[0, 'F#5', 0.8, 0.57], [0.85, 'A5', 0.55, 0.55], [1.5, 'G5', 0.55, 0.53], [2.1, 'F#5', 0.6, 0.54], [2.75, 'E5', 0.55, 0.52], [3.35, 'D5', 0.6, 0.53]] },
      { chord: 't3Em', melody: [[0, 'B5', 0.9, 0.59], [1.0, 'G5', 0.55, 0.54], [1.6, 'F#5', 0.55, 0.53], [2.2, 'E5', 0.6, 0.53], [2.9, 'D5', 0.55, 0.51], [3.5, 'E5', 0.5, 0.52]] },
      { chord: 't3G', melody: [[0, 'D5', 0.7, 0.54], [0.75, 'G5', 0.55, 0.55], [1.35, 'B5', 0.55, 0.57], [1.95, 'A5', 0.55, 0.53], [2.55, 'G5', 0.6, 0.54], [3.25, 'F#5', 0.6, 0.53]] },
      { chord: 't3C', melody: [[0, 'E5', 0.75, 0.56], [0.8, 'G5', 0.5, 0.53], [1.35, 'E5', 0.5, 0.52], [1.9, 'D5', 0.55, 0.51], [2.5, 'E5', 0.55, 0.52], [3.1, 'G5', 0.65, 0.54]] },
      { chord: 't3D', melody: [[0, 'F#5', 0.8, 0.57], [0.85, 'A5', 0.55, 0.55], [1.45, 'G5', 0.55, 0.52], [2.0, 'F#5', 0.55, 0.52], [2.6, 'E5', 0.55, 0.51], [3.2, 'D5', 0.65, 0.52]] },
      { chord: 't3Am', melody: [[0, 'E5', 0.7, 0.55], [0.75, 'C5', 0.55, 0.52], [1.35, 'B4', 0.55, 0.51], [1.95, 'C5', 0.55, 0.51], [2.55, 'E5', 0.55, 0.53], [3.15, 'G5', 0.65, 0.54]] },
      { chord: 't3Bsus', melody: [[0, 'F#5', 0.8, 0.56], [0.85, 'E5', 0.55, 0.52], [1.45, 'D5', 0.55, 0.51], [2.05, 'B4', 0.55, 0.51], [2.65, 'A4', 0.6, 0.51], [3.3, 'B4', 0.65, 0.52]] }
    ];
    const A2 = [
      A[4], A[5], A[6], A[7]
    ];

    A.forEach((bar) => a.addBar({ ...bar, arpVel: 0.25, bassVel: 0.43 }));
    B.forEach((bar) => a.addBar({ ...bar, arpVel: 0.285, bassVel: 0.46, lift: 0.03 }));
    A2.forEach((bar) => a.addBar({ ...bar, arpVel: 0.29, bassVel: 0.47, lift: 0.05, octave: true }));

    a.addTail([
      ['E2', 0, 7.2, 0.44], ['B2', 0.14, 6.9, 0.32], ['E3', 0.26, 6.7, 0.3], ['G3', 0.4, 6.4, 0.3],
      ['B3', 0.54, 6.15, 0.3], ['D4', 0.7, 5.95, 0.31], ['F#4', 0.86, 5.75, 0.31], ['G4', 1.0, 5.55, 0.31],
      ['B4', 1.2, 5.35, 0.33], ['E5', 1.42, 5.1, 0.35], ['B5', 1.7, 4.75, 0.37]
    ], 64);

    return a.finish({
      id: 'saudade',
      title: 'Saudade',
      titleHtml: 'Saudade',
      subtitle: '蓝色来信',
      composer: 'Lumen Original',
      kicker: 'Lumen Original',
      bpm: 72,
      keyName: 'E Minor',
      timeSigText: '4/4',
      timeNumerator: 4,
      beatsPerBar: 4,
      description: '略带温度的忧伤，像一封没有寄出的蓝色来信。',
      mood: '新古典 · 微光'
    }, 26.9);
  }

  function build() {
    return [makeNocturne(), makeStillwater(), makeSaudade()];
  }

  // ─────────────────────────────────────────────────────────────────────
  // Tiny SMF format-0 encoder used for the downloadable example MIDI.
  // ─────────────────────────────────────────────────────────────────────
  function encodeMidi(track) {
    const ppq = 480;
    const beatSec = 60 / track.bpm;
    const tickOf = (sec) => Math.round((sec / beatSec) * ppq);
    const events = [];
    const textEncoder = new TextEncoder();
    const meta = (tick, bytes) => events.push({ tick, order: 0, bytes });
    const addMeta = (type, payload) => meta(0, [0xff, type, payload.length, ...payload]);

    addMeta(0x03, Array.from(textEncoder.encode(track.title)));
    const us = Math.round(60000000 / track.bpm);
    addMeta(0x51, [(us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff]);
    const denominatorPower = Math.round(Math.log2(Number(track.timeSigText.split('/')[1]) || 4));
    addMeta(0x58, [track.timeNumerator || 4, denominatorPower, 24, 8]);
    events.push({ tick: 0, order: 0, bytes: [0xc0, 0] });

    let maxTick = 0;
    track.notes.forEach((note) => {
      const start = tickOf(note.start);
      const end = Math.max(start + 1, tickOf(note.end));
      maxTick = Math.max(maxTick, end);
      events.push({ tick: start, order: 2, bytes: [0x90, note.midi, Math.round(note.velocity * 127)] });
      events.push({ tick: end, order: 1, bytes: [0x80, note.midi, 0] });
    });

    const vlq = (value) => {
      const bytes = [value & 0x7f];
      value >>>= 7;
      while (value > 0) {
        bytes.unshift((value & 0x7f) | 0x80);
        value >>>= 7;
      }
      return bytes;
    };

    events.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const data = [];
    let previousTick = 0;
    events.forEach((event) => {
      data.push(...vlq(event.tick - previousTick), ...event.bytes);
      previousTick = event.tick;
    });
    data.push(...vlq(1), 0xff, 0x2f, 0x00);

    const header = [
      0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (ppq >> 8) & 0xff, ppq & 0xff
    ];
    const trackHeader = [
      0x4d, 0x54, 0x72, 0x6b,
      (data.length >>> 24) & 0xff, (data.length >>> 16) & 0xff,
      (data.length >>> 8) & 0xff, data.length & 0xff
    ];
    return new Uint8Array([...header, ...trackHeader, ...data]);
  }

  global.LumenDemo = { build, encodeMidi, noteToMidi };
})(typeof window !== 'undefined' ? window : globalThis);
