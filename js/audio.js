/* ==========================================================================
   Enesthesia ICU Suite — Web Audio Engine (SpO2 QRS Beeps & Clinical Alarms)
   ========================================================================== */

window.Enesthesia = window.Enesthesia || {};

(function (E) {
  'use strict';

  var ctx = null;
  var enabled = false;
  var volumes = { master: 0.75, qrs: 0.70, alarm: 0.80 };
  var lastAlarmTickMs = 0;

  function ensureContext() {
    if (!ctx) {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) ctx = new AudioCtx();
    }
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(function () {});
    }
    return ctx;
  }

  function playTone(freq, durationSec, gainVal, waveType, delaySec) {
    var c = ensureContext();
    if (!c || gainVal <= 0.001) return;
    var start = c.currentTime + (delaySec || 0);
    var osc = c.createOscillator();
    var g = c.createGain();
    osc.type = waveType || 'sine';
    osc.frequency.setValueAtTime(freq, start);

    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(gainVal, start + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);

    osc.connect(g);
    g.connect(c.destination);
    osc.start(start);
    osc.stop(start + durationSec + 0.02);
  }

  E.AudioEngine = {
    isEnabled: function () {
      return enabled;
    },

    setEnabled: function (flag) {
      enabled = !!flag;
      if (enabled) ensureContext();
      return enabled;
    },

    toggle: function () {
      return this.setEnabled(!enabled);
    },

    setVolumes: function (partial) {
      if (typeof partial.master === 'number') volumes.master = Math.max(0, Math.min(1, partial.master));
      if (typeof partial.qrs === 'number') volumes.qrs = Math.max(0, Math.min(1, partial.qrs));
      if (typeof partial.alarm === 'number') volumes.alarm = Math.max(0, Math.min(1, partial.alarm));
    },

    getVolumes: function () {
      return Object.assign({}, volumes);
    },

    // Pitch-modulated SpO2 pulse oximeter beep (drops realistically as SpO2 falls)
    playPulseBeep: function (spo2, forcePlay) {
      if (!enabled && !forcePlay) return;
      var sat = Math.max(60, Math.min(100, Number(spo2) || 98));
      // 100% -> ~860 Hz, 90% -> ~640 Hz, 75% -> ~430 Hz
      var freq = 310 + Math.pow((sat - 55) / 45, 1.25) * 550;
      var gain = 0.16 * volumes.master * volumes.qrs;
      playTone(freq, 0.075, gain, 'sine', 0);
    },

    // Multi-tone clinical alarm cadence
    tickAlarms: function (level, silenced, nowMs) {
      if (!enabled || silenced || level === 'none') return;
      var interval = level === 'critical' ? 1450 : 3200;
      if (nowMs - lastAlarmTickMs < interval) return;
      lastAlarmTickMs = nowMs;

      var gain = 0.17 * volumes.master * volumes.alarm;
      if (level === 'critical') {
        playTone(960, 0.11, gain, 'triangle', 0.00);
        playTone(720, 0.11, gain, 'triangle', 0.15);
        playTone(960, 0.13, gain, 'triangle', 0.30);
      } else {
        playTone(660, 0.14, gain * 0.85, 'sine', 0.00);
        playTone(520, 0.16, gain * 0.85, 'sine', 0.20);
      }
    },

    testPulse: function () {
      ensureContext();
      this.playPulseBeep(98, true);
    },

    testAlarm: function () {
      ensureContext();
      var gain = 0.17 * volumes.master * volumes.alarm;
      playTone(960, 0.11, gain, 'triangle', 0.00);
      playTone(720, 0.11, gain, 'triangle', 0.15);
      playTone(960, 0.13, gain, 'triangle', 0.30);
    }
  };
})(window.Enesthesia);
