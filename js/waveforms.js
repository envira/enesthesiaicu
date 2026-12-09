/* ==========================================================================
   Enesthesia ICU Suite — Crisp No-Glow 60 FPS High-DPI Canvas Waveform Engine
   ========================================================================== */

window.Enesthesia = window.Enesthesia || {};

(function (E) {
  'use strict';

  function gaussian(x, mean, std, amp) {
    var d = (x - mean) / std;
    return amp * Math.exp(-0.5 * d * d);
  }

  // ------------------------------------------------------------------------
  // Physiological Waveform Samplers
  // ------------------------------------------------------------------------
  function sampleECG(phase, rhythm, tSec) {
    if (rhythm === 'ASYSTOLE') {
      return 0.015 * Math.sin(tSec * 2.4);
    }
    if (rhythm === 'VF') {
      return (
        0.34 * Math.sin(tSec * 29.0) +
        0.24 * Math.sin(tSec * 41.3 + 1.1) +
        0.16 * Math.cos(tSec * 19.7)
      );
    }
    if (rhythm === 'VT') {
      var v = Math.sin(phase * Math.PI * 2);
      var wide = gaussian(phase, 0.25, 0.09, 0.92) - gaussian(phase, 0.52, 0.11, 0.52);
      return 0.15 * v + wide;
    }

    var pWave = 0;
    if (rhythm === 'AFIB') {
      pWave = 0.045 * Math.sin(tSec * 37.0) + 0.03 * Math.cos(tSec * 51.0);
    } else if (rhythm !== 'SVT') {
      pWave = gaussian(phase, 0.15, 0.028, 0.13);
    }

    var qWave = -gaussian(phase, 0.26, 0.008, 0.12);
    var rWave = gaussian(phase, 0.285, 0.011, 1.0);
    var sWave = -gaussian(phase, 0.312, 0.010, 0.24);
    var stSeg = rhythm === 'STEMI' ? gaussian(phase, 0.42, 0.08, 0.34) : 0;
    var tWave = gaussian(phase, 0.54, 0.052, rhythm === 'STEMI' ? 0.38 : 0.24);

    return pWave + qWave + rWave + sWave + stSeg + tWave;
  }

  function samplePleth(phase, live) {
    if (!E.hasMechanicalPulse(live.rhythm) || live.spo2 <= 0) return 0.02;
    var p = (phase + 0.82) % 1;
    var primary = gaussian(p, 0.24, 0.085, 0.88);
    var dicrotic = gaussian(p, 0.48, 0.095, 0.34);
    var ampScale = Math.max(0.25, Math.min(1.0, (live.sbp - 30) / 90));
    return (primary + dicrotic) * ampScale;
  }

  function sampleIBP(phase, live, respPhase, state, nowMs) {
    if (!state.modules.ibp || live.ibpDamping === 'line_off') return 0;
    if (nowMs < state.ibpZeroUntilMs) return 0;
    if (!E.hasMechanicalPulse(live.rhythm)) return 4;

    var p = (phase + 0.86) % 1;
    var sbp = live.sbp;
    var dbp = live.dbp;
    var map = live.map;
    var damp = live.ibpDamping;

    var ppvFrac = (live.ppv / 100) * 0.5;
    var respMod = 1 + ppvFrac * Math.sin(respPhase * Math.PI * 2);

    var pulse = (sbp - dbp) * respMod;
    var base = dbp;
    var shape = 0;

    if (damp === 'overdamped') {
      var narrow = pulse * 0.55;
      base = map - narrow * 0.38;
      shape = gaussian(p, 0.30, 0.14, 0.92) + gaussian(p, 0.56, 0.16, 0.28);
      return Math.max(0, base + narrow * shape);
    }

    var upstroke = gaussian(p, 0.20, 0.055, 0.98);
    var notchDip = -gaussian(p, 0.38, 0.032, 0.16);
    var dicrotic = gaussian(p, 0.46, 0.095, 0.44);
    var runoff = gaussian(p, 0.68, 0.18, 0.16);
    shape = upstroke + notchDip + dicrotic + runoff;

    if (damp === 'underdamped') {
      shape += gaussian(p, 0.175, 0.018, 0.34) - gaussian(p, 0.215, 0.016, 0.20) + gaussian(p, 0.255, 0.018, 0.12);
    }

    return Math.max(0, base + pulse * Math.max(0, shape));
  }

  function sampleEtCO2(respPhase, live) {
    if (live.capnoShape === 'apnea' || live.rr <= 0 || live.etco2 <= 0) return 0;
    var inspFrac = live.tiEff / Math.max(0.8, live.tiEff + live.teEff);
    if (respPhase < inspFrac) return 0;

    var expP = (respPhase - inspFrac) / Math.max(0.1, 1 - inspFrac);
    var peak = live.etco2;

    if (live.capnoShape === 'sharkfin') {
      if (expP < 0.06) return 0;
      if (expP < 0.88) {
        var frac = (expP - 0.06) / 0.82;
        return peak * Math.pow(frac, 0.58);
      }
      return peak * Math.max(0, 1 - (expP - 0.88) / 0.12);
    }

    if (expP < 0.07) return peak * (expP / 0.07);
    if (expP < 0.86) return peak * (0.94 + 0.06 * ((expP - 0.07) / 0.79));
    return peak * Math.max(0, 1 - (expP - 0.86) / 0.14);
  }

  function sampleCVP(phase, live) {
    var base = live.cvp;
    var a = gaussian(phase, 0.16, 0.045, 2.2);
    var c = gaussian(phase, 0.28, 0.030, 1.1);
    var x = -gaussian(phase, 0.42, 0.065, 1.9);
    var v = gaussian(phase, 0.62, 0.065, 1.8);
    var y = -gaussian(phase, 0.80, 0.060, 1.2);
    return Math.max(0, base + a + c + x + v + y);
  }

  // ------------------------------------------------------------------------
  // Ventilator Scalar Samplers (Paw, Flow, Volume)
  // ------------------------------------------------------------------------
  function sampleVentScalars(respPhase, state, nowMs) {
    var L = state.live;
    var v = state.vent;
    var holdType = (state.ventHold.type && nowMs < state.ventHold.untilMs) ? state.ventHold.type : null;

    if (holdType === 'insp') {
      return { paw: L.pplat, flow: 0, vol: L.vte };
    }
    if (holdType === 'exp') {
      return { paw: L.totalPeep, flow: 0, vol: L.autoPeep * L.cstat * 0.4 };
    }
    if (L.rrTot <= 0) {
      return { paw: v.peep, flow: 0, vol: 0 };
    }

    var tiFrac = L.tiEff / Math.max(0.8, L.tiEff + L.teEff);
    var peep = v.peep;
    var paw = peep;
    var flow = 0;
    var vol = 0;

    if (respPhase < tiFrac) {
      var ip = respPhase / tiFrac;
      if (v.mode === 'VC-CMV') {
        if (ip < 0.82) {
          var fp = ip / 0.82;
          flow = v.flow;
          vol = L.vte * fp;
          paw = L.totalPeep + (L.ppeak - L.pplat) + (L.pplat - L.totalPeep) * fp;
        } else {
          flow = 0;
          vol = L.vte;
          paw = L.pplat;
        }
      } else {
        var peakFlow = Math.min(62, Math.max(18, L.peakInspFlow || 42));
        flow = peakFlow * Math.exp(-ip * 2.1);
        vol = L.vte * (1 - Math.exp(-ip * 3.1)) / (1 - Math.exp(-3.1));
        paw = peep + (L.ppeak - peep) * Math.min(1, ip * 8);
      }
    } else {
      var ep = (respPhase - tiFrac) / Math.max(0.1, 1 - tiFrac);
      var tauNorm = Math.max(0.18, Math.min(0.68, (L.rawEff * (L.cstat / 1000)) / Math.max(0.4, L.teEff)));
      var decay = Math.exp(-ep / tauNorm);
      var peakExpFlow = Math.min(58, (L.pplat - peep) / Math.max(4, L.rawEff) * 42);
      flow = -peakExpFlow * decay;
      vol = L.vte * decay;
      paw = peep + (L.pplat - peep) * Math.exp(-ep * 9);
    }

    return { paw: paw, flow: flow, vol: Math.max(0, vol) };
  }

  // ------------------------------------------------------------------------
  // Crisp No-Glow Sweeping Canvas Trace Class
  // ------------------------------------------------------------------------
  function SweepingTrace(canvas, opts) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.color = opts.color;
    this.speedPxPerSec = opts.speedPxPerSec || 115;
    this.minY = opts.minY;
    this.maxY = opts.maxY;
    this.zeroLine = !!opts.zeroLine;
    this.fillBelow = !!opts.fillBelow;
    this.fillColor = opts.fillColor || 'rgba(255,255,255,0.06)';
    this.width = 300;
    this.height = 80;
    this.dpr = 1;
    this.x = 0;
    this.prevX = 0;
    this.prevY = null;
    this.resize();
  }

  SweepingTrace.prototype.resize = function () {
    if (!this.canvas) return;
    var rect = this.canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return;
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    this.width = Math.floor(rect.width);
    this.height = Math.floor(rect.height);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.clear();
  };

  SweepingTrace.prototype.clear = function () {
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.drawGrid();
    this.x = 0;
    this.prevX = 0;
    this.prevY = null;
  };

  SweepingTrace.prototype.drawGrid = function () {
    if (!this.zeroLine) return;
    var zy = this.valToY(0);
    this.ctx.save();
    this.ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    this.ctx.lineWidth = 1;
    this.ctx.beginPath();
    this.ctx.moveTo(0, zy);
    this.ctx.lineTo(this.width, zy);
    this.ctx.stroke();
    this.ctx.restore();
  };

  SweepingTrace.prototype.valToY = function (v) {
    var pad = 6;
    var norm = (v - this.minY) / Math.max(0.0001, this.maxY - this.minY);
    norm = Math.max(0, Math.min(1, norm));
    return this.height - pad - norm * (this.height - pad * 2);
  };

  SweepingTrace.prototype.pushSample = function (val, dt) {
    if (this.width < 8 || this.height < 8) return;
    var nextX = this.x + this.speedPxPerSec * dt;
    var y = this.valToY(val);
    var c = this.ctx;
    var gap = 14;

    if (nextX >= this.width) {
      this.x = 0;
      this.prevX = 0;
      this.prevY = y;
      c.clearRect(0, 0, gap + 4, this.height);
      if (this.zeroLine) {
        var zy0 = this.valToY(0);
        c.strokeStyle = 'rgba(148, 163, 184, 0.22)';
        c.lineWidth = 1;
        c.beginPath();
        c.moveTo(0, zy0);
        c.lineTo(gap + 4, zy0);
        c.stroke();
      }
      return;
    }

    var eraseStart = Math.ceil(this.x);
    var eraseW = Math.ceil(nextX - this.x) + gap;
    c.clearRect(eraseStart, 0, eraseW, this.height);

    if (this.zeroLine) {
      var zy = this.valToY(0);
      c.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(eraseStart, zy);
      c.lineTo(eraseStart + eraseW, zy);
      c.stroke();
    }

    if (this.prevY !== null) {
      if (this.fillBelow) {
        var baseY = this.valToY(Math.max(this.minY, 0));
        c.fillStyle = this.fillColor;
        c.beginPath();
        c.moveTo(this.prevX, baseY);
        c.lineTo(this.prevX, this.prevY);
        c.lineTo(nextX, y);
        c.lineTo(nextX, baseY);
        c.closePath();
        c.fill();
      }

      c.shadowBlur = 0;
      c.shadowColor = 'transparent';
      c.strokeStyle = this.color;
      c.lineWidth = 1.85;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(this.prevX, this.prevY);
      c.lineTo(nextX, y);
      c.stroke();
    }

    this.prevX = nextX;
    this.prevY = y;
    this.x = nextX;
  };

  // ------------------------------------------------------------------------
  // Ventilator P-V and F-V Loop Renderer
  // ------------------------------------------------------------------------
  function drawLoops(pvCanvas, fvCanvas, state) {
    if (!pvCanvas || !fvCanvas) return;
    var L = state.live;
    var v = state.vent;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var maxP = L.ppeak > 42 ? 65 : 45;

    function prep(cv) {
      var r = cv.getBoundingClientRect();
      if (r.width < 10 || r.height < 10) return null;
      if (cv.width !== Math.floor(r.width * dpr) || cv.height !== Math.floor(r.height * dpr)) {
        cv.width = Math.floor(r.width * dpr);
        cv.height = Math.floor(r.height * dpr);
      }
      var ctx = cv.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, r.width, r.height);
      return { ctx: ctx, w: r.width, h: r.height };
    }

    var pv = prep(pvCanvas);
    if (pv) {
      var c = pv.ctx, w = pv.w, h = pv.h;
      var pad = 18;
      c.strokeStyle = 'rgba(148,163,184,0.22)';
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(pad, h - pad); c.lineTo(w - 8, h - pad);
      c.moveTo(pad, h - pad); c.lineTo(pad, 12);
      c.stroke();

      var px = function (p) { return pad + (Math.max(0, Math.min(maxP, p)) / maxP) * (w - pad - 10); };
      var vy = function (vol) { return (h - pad) - (Math.max(0, Math.min(750, vol)) / 750) * (h - pad - 16); };

      c.setLineDash([3, 3]);
      c.strokeStyle = 'rgba(96,165,250,0.4)';
      c.beginPath();
      c.moveTo(px(L.totalPeep), vy(0));
      c.lineTo(px(L.pplat), vy(L.vte));
      c.stroke();
      c.setLineDash([]);

      c.strokeStyle = '#f59e0b';
      c.lineWidth = 1.8;
      c.beginPath();
      c.moveTo(px(L.totalPeep), vy(0));
      var bulgeInsp = Math.min(12, L.rawEff * 0.35);
      c.quadraticCurveTo(px((L.totalPeep + L.ppeak) * 0.55 + bulgeInsp), vy(L.vte * 0.35), px(L.ppeak), vy(L.vte));
      c.quadraticCurveTo(px((L.totalPeep + L.pplat) * 0.45), vy(L.vte * 0.72), px(v.peep), vy(0));
      c.stroke();
    }

    var fv = prep(fvCanvas);
    if (fv) {
      var c2 = fv.ctx, w2 = fv.w, h2 = fv.h;
      var pad2 = 16;
      var midY = h2 * 0.52;
      c2.strokeStyle = 'rgba(148,163,184,0.22)';
      c2.lineWidth = 1;
      c2.beginPath();
      c2.moveTo(pad2, midY); c2.lineTo(w2 - 8, midY);
      c2.moveTo(pad2, 12); c2.lineTo(pad2, h2 - 10);
      c2.stroke();

      var vx = function (vol) { return pad2 + (Math.max(0, Math.min(750, vol)) / 750) * (w2 - pad2 - 10); };
      var fy = function (fl) { return midY - (Math.max(-65, Math.min(65, fl)) / 65) * (h2 * 0.42); };

      var inspPeak = Math.min(60, Math.max(12, L.peakInspFlow || v.flow || 45));
      c2.strokeStyle = '#2dd4bf';
      c2.lineWidth = 1.8;
      c2.beginPath();
      c2.moveTo(vx(0), fy(0));
      c2.quadraticCurveTo(vx(L.vte * 0.35), fy(inspPeak), vx(L.vte), fy(0));
      var scoop = L.rawEff >= 18 ? 0.32 : 0.72;
      var pef = -Math.min(56, (L.pplat - v.peep) / Math.max(4, L.rawEff) * 40);
      c2.quadraticCurveTo(vx(L.vte * 0.85), fy(pef), vx(L.vte * 0.45), fy(pef * scoop));
      c2.quadraticCurveTo(vx(L.vte * 0.15), fy(pef * scoop * 0.35), vx(0), fy(-L.autoPeep * 1.4));
      c2.stroke();
    }
  }

  // ------------------------------------------------------------------------
  // Lobby Miniature Live Preview Canvas (ECG, SpO2, ART, Paw)
  // ------------------------------------------------------------------------
  function LobbyPreview(canvas) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.x = 0;
    this.prev = [null, null, null, null];
    this.w = 400;
    this.h = 196;
    this.dpr = 1;
    this.resize();
  }

  LobbyPreview.prototype.resize = function () {
    if (!this.canvas || !this.ctx) return;
    var r = this.canvas.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.floor(r.width);
    this.h = Math.floor(r.height);
    this.canvas.width = Math.floor(this.w * this.dpr);
    this.canvas.height = Math.floor(this.h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.ctx.clearRect(0, 0, this.w, this.h);
    this.x = 0;
    this.prev = [null, null, null, null];
  };

  LobbyPreview.prototype.step = function (tSec, dt) {
    if (!this.ctx || this.w < 10) return;
    var nextX = this.x + 105 * dt;
    var c = this.ctx;
    var laneH = this.h / 4;
    var hrPhase = (tSec * (78 / 60)) % 1;
    var respPhase = (tSec * (14 / 60)) % 1;

    var vals = [
      sampleECG(hrPhase, 'NSR', tSec) * 0.42 + 0.35,
      gaussian((hrPhase + 0.82) % 1, 0.25, 0.085, 0.65) + gaussian((hrPhase + 0.82) % 1, 0.5, 0.1, 0.25) + 0.12,
      gaussian((hrPhase + 0.86) % 1, 0.22, 0.06, 0.68) + gaussian((hrPhase + 0.86) % 1, 0.48, 0.11, 0.32) + 0.14,
      respPhase < 0.28 ? (0.18 + (respPhase / 0.28) * 0.65) : (0.18 + 0.4 * Math.exp(-(respPhase - 0.28) * 7))
    ];
    var colors = ['#22c55e', '#38bdf8', '#ef4444', '#f59e0b'];

    if (nextX >= this.w) {
      this.x = 0;
      this.prev = [null, null, null, null];
      c.clearRect(0, 0, 18, this.h);
      return;
    }

    c.clearRect(Math.ceil(this.x), 0, Math.ceil(nextX - this.x) + 14, this.h);

    for (var i = 0; i < 4; i++) {
      var y = (i + 1) * laneH - 6 - Math.max(0, Math.min(1, vals[i])) * (laneH - 12);
      if (this.prev[i] !== null) {
        c.shadowBlur = 0;
        c.strokeStyle = colors[i];
        c.lineWidth = 1.7;
        c.beginPath();
        c.moveTo(this.x, this.prev[i]);
        c.lineTo(nextX, y);
        c.stroke();
      }
      this.prev[i] = y;
    }
    this.x = nextX;
  };

  // ------------------------------------------------------------------------
  // Waveform Manager (Coordinates All Monitor + Ventilator Canvases)
  // ------------------------------------------------------------------------
  E.WaveformManager = {
    traces: {},
    lobbyPreview: null,
    cardiacPhase: 0,
    respPhase: 0,
    prevCardiacPhase: 0,
    afibJitter: 1.0,
    loopsVisible: false,

    initLobby: function () {
      var cv = document.getElementById('lobby-preview-canvas');
      if (cv) this.lobbyPreview = new LobbyPreview(cv);
    },

    initWorkspace: function () {
      this.traces = {
        ecg: new SweepingTrace(document.getElementById('canvas-ecg'), { color: '#22c55e', minY: -0.5, maxY: 1.25, speedPxPerSec: 122 }),
        spo2: new SweepingTrace(document.getElementById('canvas-spo2'), { color: '#38bdf8', minY: -0.05, maxY: 1.15, speedPxPerSec: 122 }),
        ibp: new SweepingTrace(document.getElementById('canvas-ibp'), { color: '#ef4444', minY: 0, maxY: 180, speedPxPerSec: 122 }),
        etco2: new SweepingTrace(document.getElementById('canvas-etco2'), { color: '#facc15', minY: 0, maxY: 65, speedPxPerSec: 68, fillBelow: true, fillColor: 'rgba(250, 204, 21, 0.10)' }),
        cvp: new SweepingTrace(document.getElementById('canvas-cvp'), { color: '#a78bfa', minY: 0, maxY: 22, speedPxPerSec: 96 }),
        paw: new SweepingTrace(document.getElementById('canvas-paw'), { color: '#f59e0b', minY: 0, maxY: 45, speedPxPerSec: 82, fillBelow: true, fillColor: 'rgba(245, 158, 11, 0.09)' }),
        flow: new SweepingTrace(document.getElementById('canvas-flow'), { color: '#2dd4bf', minY: -65, maxY: 65, speedPxPerSec: 82, zeroLine: true }),
        vol: new SweepingTrace(document.getElementById('canvas-vol'), { color: '#60a5fa', minY: 0, maxY: 750, speedPxPerSec: 82, fillBelow: true, fillColor: 'rgba(96, 165, 250, 0.10)' })
      };
    },

    resizeAll: function () {
      var self = this;
      Object.keys(self.traces).forEach(function (k) {
        if (self.traces[k]) self.traces[k].resize();
      });
      if (self.lobbyPreview) self.lobbyPreview.resize();
    },

    stepWorkspace: function (state, dt, tSec, nowMs) {
      var L = state.live;
      var hrBpm = Math.max(0, L.hr);
      var effBpm = (L.rhythm === 'AFIB') ? hrBpm * this.afibJitter : hrBpm;

      this.prevCardiacPhase = this.cardiacPhase;
      if (effBpm > 0) {
        this.cardiacPhase += (effBpm / 60) * dt;
        if (this.cardiacPhase >= 1) {
          this.cardiacPhase = this.cardiacPhase % 1;
          if (L.rhythm === 'AFIB') {
            this.afibJitter = 0.72 + Math.random() * 0.58;
          }
        }
      }

      if (
        E.hasMechanicalPulse(L.rhythm) &&
        effBpm > 0 &&
        this.prevCardiacPhase < 0.285 &&
        this.cardiacPhase >= 0.285
      ) {
        E.AudioEngine.playPulseBeep(L.spo2, false);
      }

      var rr = Math.max(0, L.rrTot);
      if (rr > 0) {
        this.respPhase = (this.respPhase + (rr / 60) * dt) % 1;
      }

      if (this.traces.ibp) {
        this.traces.ibp.maxY = Number(state.ibpScale || 180);
      }
      if (this.traces.paw) {
        this.traces.paw.maxY = L.ppeak > 42 ? 65 : 45;
      }

      if (this.traces.ecg) {
        if (state.modules.ecg) this.traces.ecg.pushSample(sampleECG(this.cardiacPhase, L.rhythm, tSec), dt);
        else if (this.traces.ecg.prevY !== null) this.traces.ecg.clear();
      }
      if (this.traces.spo2) {
        if (state.modules.spo2) this.traces.spo2.pushSample(samplePleth(this.cardiacPhase, L), dt);
        else if (this.traces.spo2.prevY !== null) this.traces.spo2.clear();
      }
      if (this.traces.ibp) {
        if (state.modules.ibp) this.traces.ibp.pushSample(sampleIBP(this.cardiacPhase, L, this.respPhase, state, nowMs), dt);
        else if (this.traces.ibp.prevY !== null) this.traces.ibp.clear();
      }
      if (this.traces.etco2) {
        if (state.modules.etco2) this.traces.etco2.pushSample(sampleEtCO2(this.respPhase, L), dt);
        else if (this.traces.etco2.prevY !== null) this.traces.etco2.clear();
      }
      if (this.traces.cvp) {
        if (state.modules.cvp) this.traces.cvp.pushSample(sampleCVP(this.cardiacPhase, L), dt);
        else if (this.traces.cvp.prevY !== null) this.traces.cvp.clear();
      }

      var vs = sampleVentScalars(this.respPhase, state, nowMs);
      if (this.traces.paw) this.traces.paw.pushSample(vs.paw, dt);
      if (this.traces.flow) this.traces.flow.pushSample(vs.flow, dt);
      if (this.traces.vol) this.traces.vol.pushSample(vs.vol, dt);

      if (this.loopsVisible) {
        drawLoops(
          document.getElementById('canvas-pv-loop'),
          document.getElementById('canvas-fv-loop'),
          state
        );
      }
    }
  };
})(window.Enesthesia);
