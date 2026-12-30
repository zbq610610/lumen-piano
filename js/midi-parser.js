/*!
 * LUMEN · Standard MIDI File parser
 * No dependencies. Parses Format 0/1/2, running status, tempo maps,
 * time / key signatures and sustain pedal (CC 64).
 */
(function (global) {
  'use strict';

  const MAJOR_KEYS = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'];
  const MINOR_KEYS = ['A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯'];
  const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

  class MidiParseError extends Error {
    constructor(message) {
      super(message);
      this.name = 'MidiParseError';
    }
  }

  function decodeText(bytes) {
    if (!bytes || !bytes.length) return '';
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\0/g, '').trim();
    } catch (_) {
      let out = '';
      for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
      return out.replace(/\0/g, '').trim();
    }
  }

  function normalizePitch(pitch) {
    let p = pitch;
    while (p < 21) p += 12;
    while (p > 108) p -= 12;
    return p >= 21 && p <= 108 ? p : null;
  }

  function parse(buffer, filename) {
    let data;
    try {
      if (buffer instanceof Uint8Array) {
        data = buffer;
      } else {
        data = new Uint8Array(buffer);
      }
    } catch (_) {
      throw new MidiParseError('无法读取这个文件，请确认它是有效的 MIDI 文件。');
    }

    if (data.length < 14) throw new MidiParseError('文件内容不完整，不是有效的 MIDI 文件。');
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const readTag = (offset) => String.fromCharCode(
      data[offset], data[offset + 1], data[offset + 2], data[offset + 3]
    );

    if (readTag(0) !== 'MThd') throw new MidiParseError('没有找到 MIDI 文件头，请选择标准的 .mid 或 .midi 文件。');
    const headerLength = view.getUint32(4, false);
    if (headerLength < 6 || 8 + headerLength > data.length) throw new MidiParseError('MIDI 文件头损坏，无法解析。');

    const format = view.getUint16(8, false);
    const trackCount = view.getUint16(10, false);
    const division = view.getUint16(12, false);
    if (format > 2) throw new MidiParseError('暂不支持这个版本的 MIDI 格式。');
    if (division & 0x8000) throw new MidiParseError('暂不支持 SMPTE 时间格式的 MIDI，请换一份常见的 PPQ 格式文件。');
    if (division === 0) throw new MidiParseError('MIDI 时间精度无效，无法解析。');
    if (trackCount === 0) throw new MidiParseError('这份 MIDI 没有任何轨道。');

    const channelEvents = [];
    const tempoEvents = [];
    const timeSigEvents = [];
    const keySigEvents = [];
    const trackNames = [];
    let order = 0;
    let maxTick = 0;
    let parsedTracks = 0;
    let pos = 8 + headerLength;

    for (let trackIndex = 0; trackIndex < trackCount; trackIndex++) {
      if (pos + 8 > data.length) break;
      const tag = readTag(pos);
      const trackLength = view.getUint32(pos + 4, false);
      if (pos + 8 + trackLength > data.length) throw new MidiParseError('MIDI 轨道数据不完整，文件可能已损坏。');
      pos += 8;
      if (tag !== 'MTrk') {
        pos += trackLength;
        continue;
      }

      const end = pos + trackLength;
      let p = pos;
      let tick = 0;
      let running = 0;
      let reachedEnd = false;
      parsedTracks++;

      const readVarLen = () => {
        let value = 0;
        let count = 0;
        let byte = 0;
        do {
          if (p >= end) throw new MidiParseError('MIDI 轨道数据意外中断，无法解析。');
          byte = data[p++];
          value = (value << 7) | (byte & 0x7f);
          count++;
          if (count > 4) throw new MidiParseError('MIDI 轨道中包含无效的变长数据。');
        } while (byte & 0x80);
        return value >>> 0;
      };

      try {
        while (p < end) {
          tick += readVarLen();
          if (tick > maxTick) maxTick = tick;
          if (p >= end) break;
          let status = data[p];
          if (status & 0x80) {
            p++;
            if (status < 0xf0) running = status;
          } else {
            if (!running) throw new MidiParseError('MIDI 轨道缺少状态字节，文件可能已损坏。');
            status = running;
          }

          if (status === 0xff) {
            if (p >= end) break;
            const type = data[p++];
            const length = readVarLen();
            if (p + length > end) throw new MidiParseError('MIDI 元数据超出轨道范围。');
            const start = p;
            if (type === 0x51 && length === 3) {
              const us = (data[start] << 16) | (data[start + 1] << 8) | data[start + 2];
              if (us > 0) tempoEvents.push({ tick, order: order++, us });
            } else if (type === 0x58 && length >= 2) {
              const numerator = data[start];
              const exponent = data[start + 1];
              if (numerator > 0 && exponent >= 0 && exponent <= 6) {
                timeSigEvents.push({ tick, order: order++, numerator, denominator: 1 << exponent });
              }
            } else if (type === 0x59 && length >= 2) {
              let sf = data[start];
              if (sf > 127) sf -= 256;
              const minor = data[start + 1] === 1;
              if (sf >= -7 && sf <= 7) keySigEvents.push({ tick, order: order++, sf, minor });
            } else if (type === 0x03 || type === 0x01) {
              const text = decodeText(data.subarray(start, start + length));
              if (text) trackNames.push({ tick, order: order++, text });
            }
            p += length;
            if (type === 0x2f) {
              reachedEnd = true;
              break;
            }
          } else if (status === 0xf0 || status === 0xf7) {
            const length = readVarLen();
            p += length;
            if (p > end) throw new MidiParseError('MIDI SysEx 数据超出轨道范围。');
          } else if (status >= 0xf0) {
            // System-common messages are not meaningful inside SMF, but skipping
            // their data bytes keeps the reader resilient to unusual exporters.
            if (status === 0xf2) p += 2;
            else if (status === 0xf1 || status === 0xf3) p += 1;
          } else {
            const kind = status & 0xf0;
            const channel = status & 0x0f;
            if (kind === 0xc0 || kind === 0xd0) {
              if (p >= end) throw new MidiParseError('MIDI 事件数据不完整。');
              p += 1;
            } else {
              if (p + 1 >= end) throw new MidiParseError('MIDI 事件数据不完整。');
              const d1 = data[p++] & 0x7f;
              const d2 = data[p++] & 0x7f;
              if (channel === 9) continue; // channel 10: percussion is not drawn
              if (kind === 0x90 && d2 > 0) {
                channelEvents.push({ tick, order: order++, kind: 'on', channel, pitch: d1, velocity: d2 / 127 });
              } else if (kind === 0x80 || (kind === 0x90 && d2 === 0)) {
                channelEvents.push({ tick, order: order++, kind: 'off', channel, pitch: d1 });
              } else if (kind === 0xb0 && d1 === 64) {
                channelEvents.push({ tick, order: order++, kind: 'pedal', channel, value: d2 });
              }
            }
          }
        }
      } catch (error) {
        if (error instanceof MidiParseError) throw error;
        throw new MidiParseError('解析 MIDI 轨道时遇到问题，文件可能已损坏。');
      }

      if (!reachedEnd && tick > maxTick) maxTick = tick;
      pos = end;
    }

    if (!parsedTracks) throw new MidiParseError('没有在文件中找到可读取的 MIDI 轨道。');
    if (!channelEvents.some((event) => event.kind === 'on')) {
      throw new MidiParseError('这份 MIDI 中没有可演奏的音符，请换一份钢琴或旋律 MIDI 试试。');
    }

    // ---- Tempo map --------------------------------------------------------
    tempoEvents.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const segments = [{ tick: 0, us: 500000, sec: 0 }];
    for (const event of tempoEvents) {
      const last = segments[segments.length - 1];
      if (event.tick === last.tick) {
        last.us = event.us;
      } else if (event.tick > last.tick) {
        const sec = last.sec + ((event.tick - last.tick) * last.us) / 1000000 / division;
        segments.push({ tick: event.tick, us: event.us, sec });
      }
    }

    const tickToSec = (tick) => {
      let lo = 0;
      let hi = segments.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (segments[mid].tick <= tick) lo = mid;
        else hi = mid - 1;
      }
      const seg = segments[lo];
      return seg.sec + ((tick - seg.tick) * seg.us) / 1000000 / division;
    };

    // ---- Notes: pair note-on / note-off and apply sustain pedal ----------
    channelEvents.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const channelStates = Array.from({ length: 16 }, () => ({ active: new Map(), pedal: false }));
    const rawNotes = [];

    // Real piano pedalling can hang dozens of notes over an entire passage.
    // For a readable light field and a playable synth voice, blend at most
    // 2.2 seconds of pedal ring beyond the actual key release.
    const MAX_PEDAL_BLEND_SECONDS = 2.2;

    const closeNote = (note, endTick) => {
      const safeEnd = Math.max(endTick, note.startTick + Math.max(1, Math.round(division / 32)));
      const pitch = normalizePitch(note.pitch);
      if (pitch === null) return;
      rawNotes.push({
        startTick: note.startTick,
        endTick: safeEnd,
        keyEndTick: note.keyEndTick !== null && note.keyEndTick !== undefined ? Math.min(safeEnd, note.keyEndTick) : safeEnd,
        midi: pitch,
        velocity: note.velocity,
        channel: note.channel
      });
    };

    for (const event of channelEvents) {
      const state = channelStates[event.channel];
      if (event.kind === 'pedal') {
        if (event.value >= 64) {
          state.pedal = true;
        } else if (state.pedal) {
          state.pedal = false;
          for (const [pitch, note] of state.active) {
            if (note.endTick !== null) {
              closeNote(note, event.tick);
              state.active.delete(pitch);
            }
          }
        }
      } else if (event.kind === 'on') {
        const previous = state.active.get(event.pitch);
        if (previous) closeNote(previous, event.tick);
        state.active.set(event.pitch, {
          startTick: event.tick,
          endTick: null,
          keyEndTick: null,
          pitch: event.pitch,
          velocity: event.velocity,
          channel: event.channel
        });
      } else if (event.kind === 'off') {
        const note = state.active.get(event.pitch);
        if (!note || note.endTick !== null) continue;
        if (state.pedal) {
          note.endTick = event.tick;
          note.keyEndTick = event.tick;
        } else {
          closeNote(note, event.tick);
          state.active.delete(event.pitch);
        }
      }
    }

    const finishTick = Math.max(maxTick, 0);
    for (const state of channelStates) {
      for (const note of state.active.values()) {
        closeNote(note, note.endTick !== null ? finishTick : finishTick);
      }
    }

    if (!rawNotes.length) throw new MidiParseError('这份 MIDI 中没有可以显示的音符。');

    rawNotes.sort((a, b) => a.startTick - b.startTick || a.midi - b.midi || a.velocity - b.velocity);
    const firstTick = rawNotes[0].startTick;
    const endTickOfMusic = rawNotes.reduce((max, note) => Math.max(max, note.endTick), 0);
    const firstSec = tickToSec(firstTick);

    const notes = rawNotes.map((note) => {
      const start = Math.max(0, tickToSec(note.startTick) - firstSec);
      const keyEnd = tickToSec(note.keyEndTick) - firstSec;
      const naturalEnd = tickToSec(note.endTick) - firstSec;
      const end = Math.max(
        start + 0.05,
        Math.min(naturalEnd, keyEnd + MAX_PEDAL_BLEND_SECONDS)
      );
      return {
        midi: note.midi,
        start,
        end: Math.min(end, start + 12),
        duration: Math.min(end - start, 12),
        velocity: Math.min(1, Math.max(0.08, note.velocity)),
        channel: note.channel
      };
    });
    notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
    notes.forEach((note, index) => { note.id = index; });

    let duration = 0;
    for (const note of notes) duration = Math.max(duration, note.end);
    duration = Math.round(duration * 100) / 100;
    if (!isFinite(duration) || duration <= 0) throw new MidiParseError('无法计算出这份 MIDI 的时长。');

    // Average BPM from the actual musical span (beats / seconds).
    const spanBeats = Math.max(0.001, (endTickOfMusic - firstTick) / division);
    const averageBpm = Math.max(20, Math.min(360, Math.round((spanBeats / duration) * 60)));
    const firstTempo = tempoEvents[0] && tempoEvents[0].tick === 0 ? tempoEvents[0].us : 500000;
    const baseBpm = Math.round(60000000 / firstTempo);
    const bpm = tempoEvents.length <= 1 ? baseBpm : averageBpm;

    // ---- Metadata ---------------------------------------------------------
    timeSigEvents.sort((a, b) => a.tick - b.tick || a.order - b.order);
    keySigEvents.sort((a, b) => a.tick - b.tick || a.order - b.order);
    trackNames.sort((a, b) => a.tick - b.tick || a.order - b.order);

    const initialTimeSig = timeSigEvents[0] || { numerator: 4, denominator: 4 };
    const initialKeySig = keySigEvents[0];
    let keyName = '';
    if (initialKeySig) {
      const table = initialKeySig.minor ? MINOR_KEYS : MAJOR_KEYS;
      const key = table[initialKeySig.sf + 7];
      if (key) keyName = `${key} ${initialKeySig.minor ? 'Minor' : 'Major'}`;
    }

    const baseName = String(filename || 'Untitled').replace(/^.*[\\/]/, '').replace(/\.(mid|midi|kar)$/i, '');
    const cleanName = baseName.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
    const title = (cleanName || '未命名乐谱').slice(0, 90);

    const metaTitle = trackNames.map((t) => t.text).find((text) => text && !/^untitled/i.test(text) && text.length < 90);

    return {
      title,
      metaTitle: metaTitle || '',
      notes,
      duration,
      noteCount: notes.length,
      bpm,
      baseBpm,
      timeSignature: {
        numerator: initialTimeSig.numerator,
        denominator: initialTimeSig.denominator
      },
      timeSigText: `${initialTimeSig.numerator}/${initialTimeSig.denominator}`,
      keyName: keyName || '—',
      format,
      trackCount: parsedTracks,
      isMidi: true
    };
  }

  global.LumenMidi = { parse, MidiParseError, BLACK_KEYS };
})(typeof window !== 'undefined' ? window : globalThis);
