/* ==========================================================================
   Enesthesia ICU Suite — Cardiopulmonary, Ventilator, Pharmacology & ABG Engine
   Uses full float64 internal integrators (state.sim) to eliminate rounding lock.
   ========================================================================== */

window.Enesthesia = window.Enesthesia || {};

(function (E) {
  'use strict';

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function lerp(a, b, t) {
    return a + (b - a) * clamp(t, 0, 1);
  }

  function calcMAP(sbp, dbp) {
    return Math.round(dbp + (sbp - dbp) / 3);
  }

  function hasMechanicalPulse(rhythm) {
    return rhythm !== 'VF' && rhythm !== 'ASYSTOLE' && rhythm !== 'PEA';
  }

  // Standard Hill oxyhemoglobin dissociation curve with Bohr pH shift
  function pao2ToSpo2(pao2, ph) {
    var p50 = 26.8 * Math.pow(10, -0.48 * (ph - 7.40));
    var p = Math.max(1, pao2);
    var n = 2.7;
    var sat = 100 * Math.pow(p, n) / (Math.pow(p, n) + Math.pow(p50, n));
    return clamp(sat, 42, 100);
  }

  // Ensure state.sim exists even if restoring an older snapshot/payload
  function ensureSim(state) {
    if (!state.sim) {
      var L = state.live || {};
      state.sim = {
        hr: Number(L.hr) || 78,
        spo2: Number(L.spo2) || 98,
        sbp: Number(L.sbp) || 122,
        dbp: Number(L.dbp) || 76,
        etco2: Number(L.etco2) || 38,
        cvp: Number(L.cvp) || 7,
        ppv: Number(L.ppv) || 7,
        paco2: Number(L.paco2) || 40,
        pao2: Number(L.pao2) || 118,
        hco3: Number(L.hco3) || 24.0,
        lactate: Number(L.lactate) || 1.1
      };
    }
    return state.sim;
  }

  // Sum all active infusion, bolus, and custom drug deltas
  function computeDrugDeltas(state, dt, nowMs) {
    var deltas = {
      hr: 0, sbp: 0, dbp: 0, cvp: 0, raw: 0, crs: 0,
      drive: 0, hco3: 0, lactate: 0, shunt: 0, co2Bump: 0, ppvDelta: 0
    };

    var naloxoneFactor = 0;

    // 1. Prune expired boluses & calculate bolus PK/PD curve (fast 2.5s rise, smooth washout)
    state.activeBoluses = (state.activeBoluses || []).filter(function (b) {
      return (nowMs - b.givenAtMs) < (b.durationSec || 120) * 1000;
    });

    state.activeBoluses.forEach(function (b) {
      var elapsed = Math.max(0, (nowMs - b.givenAtMs) / 1000);
      var dur = Math.max(10, b.durationSec || 120);
      var onset = Math.min(1, elapsed / 2.5);
      var decay = Math.max(0, 1 - Math.pow(elapsed / dur, 1.4));
      var w = onset * decay;
      if (b.reversesOpioid) {
        naloxoneFactor = Math.max(naloxoneFactor, w);
      }
      var eff = b.effects || {};
      Object.keys(deltas).forEach(function (k) {
        if (typeof eff[k] === 'number') deltas[k] += eff[k] * w;
      });
    });

    // 2. Built-in + custom infusions with responsive first-order effect-site equilibration
    var allInfusions = E.INFUSIONS.concat(
      (state.customDrugs || []).filter(function (d) { return d.type === 'infusion'; })
    );

    allInfusions.forEach(function (inf) {
      var targetDose = Number(state.infusionDoses[inf.id] || 0);
      var targetFrac = inf.max > 0 ? clamp(targetDose / inf.max, 0, 1) : 0;
      var curFrac = Number(state.infusionEffect[inf.id] || 0);
      var tau = Math.max(1.5, inf.tauSec || 4.0);
      var nextFrac = curFrac + (targetFrac - curFrac) * (1 - Math.exp(-dt / tau));
      if (Math.abs(nextFrac - targetFrac) < 0.0005) nextFrac = targetFrac;
      state.infusionEffect[inf.id] = nextFrac;

      if (nextFrac > 0) {
        var eff = inf.effectsAtMax || {};
        Object.keys(deltas).forEach(function (k) {
          if (typeof eff[k] === 'number') {
            var val = eff[k] * nextFrac;
            // Naloxone reverses fentanyl respiratory depression
            if (inf.id === 'fentanyl' && k === 'drive' && naloxoneFactor > 0) {
              val *= (1 - 0.92 * naloxoneFactor);
            }
            deltas[k] += val;
          }
        });
      }
    });

    state.drugDeltas = deltas;
    return deltas;
  }

  // Smoothly trend baseline patient mechanics when Faculty selects staged transition
  function stepPatientTrend(state, dt) {
    var dur = state.trendDurationSec || 0;
    var numericKeys = ['crs', 'raw', 'shunt', 'vco2', 'baseHco3', 'baseLactate', 'baseHr', 'baseSbp', 'baseDbp', 'baseCvp', 'baseDrive', 'temp'];
    if (dur <= 0.1) {
      numericKeys.forEach(function (k) {
        state.patient[k] = state.targetPatient[k];
      });
      state.patient.rhythm = state.targetPatient.rhythm;
      state.patient.ibpDamping = state.targetPatient.ibpDamping;
      state.patient.capnoShape = state.targetPatient.capnoShape;
      return;
    }
    var alpha = 1 - Math.exp(-dt / Math.max(1, dur * 0.35));
    numericKeys.forEach(function (k) {
      state.patient[k] = lerp(state.patient[k], state.targetPatient[k], alpha);
    });
    state.patient.rhythm = state.targetPatient.rhythm;
    state.patient.ibpDamping = state.targetPatient.ibpDamping;
    state.patient.capnoShape = state.targetPatient.capnoShape;
  }

  // Main continuous physics tick (called ~20 Hz from app loop)
  E.stepPhysiology = function (state, dt, nowMs, snapImmediate) {
    stepPatientTrend(state, dt);

    var d = computeDrugDeltas(state, dt, nowMs);
    var p = state.patient;
    var v = state.vent;
    var L = state.live;
    var S = ensureSim(state);

    // Effective lung mechanics including drug deltas
    var crs = clamp(p.crs + d.crs, 12, 95);       // mL/cmH2O
    var raw = clamp(p.raw + d.raw, 4, 42);        // cmH2O / (L/s)
    var shunt = clamp(p.shunt + d.shunt, 3, 62);  // %
    var drive = clamp(p.baseDrive + d.drive, 0, 40);

    var effFio2 = (nowMs < state.o2BoostUntilMs) ? 100 : clamp(v.fio2, 21, 100);
    var setPeep = clamp(v.peep, 0, 24);

    // ------------------------------------------------------------------
    // 1. VENTILATOR MECHANICS BY MODE
    // ------------------------------------------------------------------
    var rrTot = v.rr;
    var vte = v.vt;
    var ti = clamp(v.ti || 1.0, 0.45, 2.2);
    var flowLpm = clamp(v.flow || 48, 20, 90);
    var peakInspFlow = flowLpm;
    var ppeak = 20;
    var pplat = 15;
    var autoPeep = 0;

    if (v.mode === 'VC-CMV') {
      rrTot = Math.max(v.rr, drive > v.rr ? Math.round(drive) : v.rr);
      vte = clamp(v.vt, 200, 850);
      ti = clamp((vte / 1000) / (flowLpm / 60) + 0.15, 0.55, 2.0);
      peakInspFlow = flowLpm;
    } else if (v.mode === 'PC-CMV') {
      rrTot = Math.max(v.rr, drive > v.rr ? Math.round(drive) : v.rr);
      ti = clamp(v.ti || 1.0, 0.5, 2.2);
      var tauResp = raw * (crs / 1000); // seconds
      var fillFrac = 1 - Math.exp(-ti / Math.max(0.18, tauResp));
      vte = clamp(v.pinsp * crs * fillFrac, 150, 900);
      peakInspFlow = clamp((v.pinsp / Math.max(4, raw)) * 60, 18, 85);
    } else if (v.mode === 'PRVC') {
      rrTot = Math.max(v.rr, drive > v.rr ? Math.round(drive) : v.rr);
      ti = clamp(v.ti || 1.0, 0.55, 2.0);
      vte = clamp(v.vt, 200, 850);
      peakInspFlow = clamp((vte / 1000) / Math.max(0.35, ti) * 95, 20, 80);
    } else if (v.mode === 'PSV') {
      // Spontaneous mode — depends directly on patient respiratory drive
      rrTot = drive < 2 ? 0 : Math.round(drive);
      if (rrTot === 0) {
        vte = 0;
        ti = 1.0;
        peakInspFlow = 0;
      } else {
        var effortP = clamp(4 + (drive - 12) * 0.15, 2, 10);
        var drivePressure = clamp(v.ps + effortP, 4, 32);
        var tauPS = raw * (crs / 1000);
        ti = clamp(0.7 + tauPS * 0.65, 0.6, 1.5);
        vte = clamp(drivePressure * crs * (1 - Math.exp(-ti / Math.max(0.2, tauPS))), 160, 820);
        peakInspFlow = clamp((drivePressure / Math.max(4, raw)) * 60, 18, 80);
      }
    }

    var tCycle = rrTot > 0 ? (60 / rrTot) : 6.0;
    var te = Math.max(0.35, tCycle - ti);
    var tauExp = Math.max(0.25, raw * (crs / 1000) * 1.15);

    // Incomplete emptying -> Auto-PEEP (intrinsic PEEP)
    var trappedFrac = Math.exp(-te / tauExp);
    autoPeep = rrTot > 0 ? clamp((vte / crs) * trappedFrac * 1.15, 0, 14) : 0;
    if (autoPeep < 0.25) autoPeep = 0;
    var totalPeep = setPeep + autoPeep;

    // Pressures
    var elasticP = vte / crs;
    if (v.mode === 'VC-CMV') {
      var resP = (flowLpm / 60) * raw;
      pplat = totalPeep + elasticP;
      ppeak = pplat + resP;
    } else if (v.mode === 'PC-CMV') {
      ppeak = setPeep + v.pinsp;
      pplat = Math.min(ppeak, totalPeep + elasticP);
    } else if (v.mode === 'PRVC') {
      pplat = totalPeep + elasticP;
      ppeak = pplat + raw * 0.25;
    } else {
      ppeak = rrTot > 0 ? (setPeep + v.ps) : setPeep;
      pplat = rrTot > 0 ? Math.min(ppeak, totalPeep + elasticP * 0.85) : setPeep;
    }

    var drivingP = Math.max(0, pplat - totalPeep);
    var pmean = rrTot > 0 ? (totalPeep + (ppeak - totalPeep) * (ti / tCycle) * 0.65) : setPeep;
    var mve = (vte * rrTot) / 1000;
    var ieDen = Math.max(0.4, te / Math.max(0.2, ti));
    var ieRatio = ieDen >= 1 ? ('1:' + ieDen.toFixed(1)) : ((1 / ieDen).toFixed(1) + ':1');
    var rsbi = (vte > 40 && rrTot > 0) ? Math.round(rrTot / (vte / 1000)) : 0;

    // Save hold maneuver measurements if active
    if (state.ventHold.type && nowMs < state.ventHold.untilMs) {
      state.ventHold.pplat = pplat;
      state.ventHold.cstat = crs;
      state.ventHold.totalPeep = totalPeep;
      state.ventHold.autoPeep = autoPeep;
    } else if (state.ventHold.type && nowMs >= state.ventHold.untilMs) {
      state.ventHold.type = null;
    }

    // ------------------------------------------------------------------
    // 2. GAS EXCHANGE & LIVE ABG (Full Float64 Integrators)
    // ------------------------------------------------------------------
    var deadSpace = clamp(145 + (p.shunt * 1.1) + (autoPeep * 4), 130, 290);
    var va = Math.max(0.45, ((Math.max(0, vte - deadSpace)) * rrTot) / 1000);
    var targetPaco2 = clamp((0.863 * p.vco2) / va + d.co2Bump, 18, 105);

    var gasAlpha = snapImmediate ? 1.0 : (1 - Math.exp(-dt / 3.2));
    var metabAlpha = snapImmediate ? 1.0 : (1 - Math.exp(-dt / 4.5));
    var hemoAlpha = snapImmediate ? 1.0 : (1 - Math.exp(-dt / 1.6));

    S.paco2 = lerp(S.paco2, targetPaco2, gasAlpha);

    // PEEP recruitment benefit on shunt
    var recruitmentGain = clamp((setPeep - 5) * (shunt / 42) * 1.45, -4, 16);
    var effShunt = clamp(shunt - recruitmentGain, 3, 60);

    // Alveolar O2 tension + venous admixture shunt attenuation
    var pao2Alv = Math.max(20, (effFio2 / 100) * (760 - 47) - (S.paco2 / 0.8));
    var shuntRatio = effShunt / 100;
    var pao2ArtTarget = clamp(pao2Alv * Math.pow(1 - shuntRatio, 1.85) + 38 * shuntRatio, 34, 480);
    S.pao2 = lerp(S.pao2, pao2ArtTarget, gasAlpha);

    // Metabolic acid-base (Lactate + HCO3 + drug effects)
    var curMap = S.dbp + (S.sbp - S.dbp) / 3;
    var targetLactate = clamp(p.baseLactate + d.lactate + (S.pao2 < 52 ? 1.8 : 0) + (curMap < 58 ? 1.5 : 0), 0.5, 16.0);
    S.lactate = lerp(S.lactate, targetLactate, metabAlpha);

    var lactDelta = Math.max(0, S.lactate - p.baseLactate);
    var targetHco3 = clamp(p.baseHco3 + d.hco3 - lactDelta * 0.78, 8.0, 44.0);
    S.hco3 = lerp(S.hco3, targetHco3, metabAlpha);

    // Henderson-Hasselbalch pH & Base Excess
    var ph = clamp(6.1 + Math.log10(Math.max(4, S.hco3) / (0.03 * Math.max(10, S.paco2))), 6.80, 7.72);
    var be = (S.hco3 - 24.4) + (14.8 * (ph - 7.40));
    var pfRatio = Math.round(S.pao2 / (effFio2 / 100));
    var spo2Target = pao2ToSpo2(S.pao2, ph);

    // EtCO2 lags PaCO2 by physiological dead-space gradient (3–10 mmHg)
    var etco2Grad = 3 + (effShunt * 0.14);
    var etco2Target = rrTot === 0 ? 0 : clamp(S.paco2 - etco2Grad, 8, 95);

    // ------------------------------------------------------------------
    // 3. HEART-LUNG HEMODYNAMICS + RHYTHM EFFECTS (Drugs always modulate HR/BP!)
    // ------------------------------------------------------------------
    var peepExcess = Math.max(0, totalPeep - 6);
    var peepBpDrop = peepExcess * 1.9;
    var peepHrComp = peepExcess * 1.1;
    var peepCvpRise = peepExcess * 0.45;
    var hypoxHr = spo2Target < 88 ? (88 - spo2Target) * 0.8 : 0;

    var rhythm = p.rhythm;
    var baseHrForRhythm = p.baseHr;
    var baseSbpForRhythm = p.baseSbp;
    var baseDbpForRhythm = p.baseDbp;

    // Rhythm sets baseline before drug deltas so chronotropes (Atropine/Epi/Dexmed) still visibly vary HR
    if (rhythm === 'SBRADY') {
      baseHrForRhythm = Math.min(44, p.baseHr);
    } else if (rhythm === 'SVT') {
      baseHrForRhythm = Math.max(170, p.baseHr);
      baseSbpForRhythm = Math.min(92, p.baseSbp);
      baseDbpForRhythm = Math.min(58, p.baseDbp);
    } else if (rhythm === 'VT') {
      baseHrForRhythm = Math.max(160, p.baseHr);
      baseSbpForRhythm = Math.min(82, p.baseSbp);
      baseDbpForRhythm = Math.min(50, p.baseDbp);
    }

    var hrTarget = clamp(baseHrForRhythm + d.hr + peepHrComp + hypoxHr, 24, 210);
    var sbpTarget = clamp(baseSbpForRhythm + d.sbp - peepBpDrop, 44, 235);
    var dbpTarget = clamp(baseDbpForRhythm + d.dbp - peepBpDrop * 0.55, 22, 140);
    if (dbpTarget > sbpTarget - 14) dbpTarget = sbpTarget - 14;
    var cvpTarget = clamp(p.baseCvp + d.cvp + peepCvpRise, 0, 26);

    if (rhythm === 'VF' || rhythm === 'ASYSTOLE') {
      hrTarget = 0; sbpTarget = 0; dbpTarget = 0;
    } else if (rhythm === 'PEA') {
      sbpTarget = 0; dbpTarget = 0;
    }

    var ppvTarget = hasMechanicalPulse(rhythm)
      ? clamp(6 + peepExcess * 0.75 + (sbpTarget < 95 ? 7 : 0) + (p.ibpDamping === 'high_ppv' ? 11 : 0) + d.ppvDelta, 3, 28)
      : 0;

    // ------------------------------------------------------------------
    // 4. INTEGRATE IN FULL FLOAT64, THEN COMMIT DISPLAY VALUES TO state.live
    // ------------------------------------------------------------------
    var mechPulse = hasMechanicalPulse(rhythm);

    if (state.coupled) {
      if (mechPulse || rhythm === 'PEA') {
        S.hr = lerp(S.hr, hrTarget, hemoAlpha);
      } else {
        S.hr = 0;
      }
      if (mechPulse) {
        S.spo2 = lerp(S.spo2, spo2Target, gasAlpha);
        S.sbp = lerp(S.sbp, sbpTarget, hemoAlpha);
        S.dbp = lerp(S.dbp, dbpTarget, hemoAlpha);
        S.etco2 = lerp(S.etco2, etco2Target, gasAlpha);
        S.ppv = lerp(S.ppv, ppvTarget, hemoAlpha);
      } else {
        S.spo2 = 0;
        S.sbp = 0;
        S.dbp = 0;
        S.etco2 = lerp(S.etco2, 8, gasAlpha);
        S.ppv = 0;
      }
      S.cvp = lerp(S.cvp, cvpTarget, hemoAlpha);

      // Subtle physiological respiratory sinus arrhythmia (±1 bpm) when perfusing sinus rhythm
      var hrv = 0;
      if (mechPulse && (rhythm === 'NSR' || rhythm === 'STACH' || rhythm === 'SBRADY')) {
        hrv = Math.sin((nowMs / 1000) * ((Math.max(8, rrTot) / 60) * Math.PI * 2)) * 0.8;
      }

      L.hr = (mechPulse || rhythm === 'PEA') ? Math.max(0, Math.round(S.hr + hrv)) : 0;
      L.spo2 = mechPulse ? Math.round(clamp(S.spo2, 42, 100)) : 0;
      L.sbp = mechPulse ? Math.round(S.sbp) : 0;
      L.dbp = mechPulse ? Math.round(S.dbp) : 0;
      L.etco2 = Math.round(Math.max(0, S.etco2));
      L.rr = rrTot;
      L.cvp = Math.round(S.cvp);
      L.ppv = mechPulse ? Math.round(S.ppv) : 0;
      L.temp = Number(p.temp.toFixed(1));
    } else {
      L.hr = (mechPulse || rhythm === 'PEA') ? Math.round(state.manual.hr) : 0;
      L.spo2 = mechPulse ? Math.round(state.manual.spo2) : 0;
      L.sbp = mechPulse ? Math.round(state.manual.sbp) : 0;
      L.dbp = mechPulse ? Math.round(state.manual.dbp) : 0;
      L.etco2 = Math.round(state.manual.etco2);
      L.rr = Math.round(state.manual.rr);
      L.cvp = Math.round(state.manual.cvp);
      L.ppv = mechPulse ? Math.round(ppvTarget) : 0;
      L.temp = Number(Number(state.manual.temp).toFixed(1));
      // Keep sim aligned so switching back to Coupled is seamless
      S.hr = L.hr; S.spo2 = L.spo2; S.sbp = L.sbp; S.dbp = L.dbp; S.etco2 = L.etco2; S.cvp = L.cvp;
    }

    L.map = mechPulse ? calcMAP(L.sbp, L.dbp) : 0;
    L.rhythm = rhythm;
    L.ibpDamping = p.ibpDamping;
    if (p.capnoShape === 'auto') {
      L.capnoShape = rrTot === 0 ? 'apnea' : (raw >= 18 ? 'sharkfin' : 'normal');
    } else {
      L.capnoShape = p.capnoShape;
    }

    // Vent telemetry commit
    L.ppeak = Math.round(ppeak);
    L.pplat = Math.round(pplat);
    L.pmean = Math.round(pmean);
    L.drivingP = Math.round(drivingP);
    L.autoPeep = Number(autoPeep.toFixed(1));
    L.totalPeep = Number(totalPeep.toFixed(1));
    L.vte = Math.round(vte);
    L.mve = Number(mve.toFixed(1));
    L.rrTot = rrTot;
    L.cstat = Math.round(crs);
    L.rawEff = Math.round(raw);
    L.ieRatio = ieRatio;
    L.rsbi = rsbi;
    L.effFio2 = Math.round(effFio2);
    L.tiEff = ti;
    L.teEff = te;
    L.peakInspFlow = Math.round(peakInspFlow);

    // ABG display commit (rounded only here, never fed back into S!)
    L.ph = Number(ph.toFixed(2));
    L.paco2 = Math.round(S.paco2);
    L.hco3 = Number(S.hco3.toFixed(1));
    L.be = Number(be.toFixed(1));
    L.lactate = Number(S.lactate.toFixed(1));
    L.pao2 = Math.round(S.pao2);
    L.pfRatio = pfRatio;

    // ------------------------------------------------------------------
    // 5. EVALUATE CLINICAL ALARMS
    // ------------------------------------------------------------------
    var crits = [];
    var warns = [];
    var flash = [];

    if (!mechPulse) {
      crits.push('CARDIAC ARREST (' + L.rhythm + ')');
      flash.push('ecg', 'ibp', 'spo2');
    } else {
      if (state.modules.ecg && (L.hr < 45 || L.hr > 145)) { crits.push('HR CRITICAL (' + L.hr + ')'); flash.push('ecg'); }
      else if (state.modules.ecg && (L.hr < 50 || L.hr > 120)) { warns.push('HR OUT OF RANGE (' + L.hr + ')'); }

      if (state.modules.spo2 && L.spo2 < 86) { crits.push('SEVERE HYPOXIA SpO₂ ' + L.spo2 + '%'); flash.push('spo2'); }
      else if (state.modules.spo2 && L.spo2 < 92) { warns.push('LOW SpO₂ ' + L.spo2 + '%'); }

      if (state.modules.ibp && L.ibpDamping !== 'line_off' && nowMs >= state.ibpZeroUntilMs) {
        if (L.map < 55) { crits.push('SEVERE HYPOTENSION MAP ' + L.map); flash.push('ibp'); }
        else if (L.map < 65 || L.sbp > 180) { warns.push('BP ALERT ' + L.sbp + '/' + L.dbp); }
      }
    }

    if (L.rrTot === 0 || L.capnoShape === 'apnea') {
      crits.push('APNEA DETECTED');
      flash.push('etco2');
    } else if (state.modules.etco2 && (L.etco2 > 55 || L.etco2 < 24)) {
      warns.push('EtCO₂ ' + L.etco2 + ' mmHg');
    }

    if (L.ppeak >= 38) { crits.push('HIGH AIRWAY PRESSURE Ppeak ' + L.ppeak); }
    else if (L.ppeak >= 32) { warns.push('ELEVATED Ppeak ' + L.ppeak); }
    if (L.autoPeep >= 3.0) { warns.push('AUTO-PEEP ' + L.autoPeep + ' cmH₂O'); }

    if (crits.length > 0) {
      state.alarms = { level: 'critical', messages: crits.concat(warns), flashingBoxes: flash };
    } else if (warns.length > 0) {
      state.alarms = { level: 'warning', messages: warns, flashingBoxes: flash };
    } else {
      state.alarms = { level: 'none', messages: [], flashingBoxes: [] };
    }
  };

  E.calcMAP = calcMAP;
  E.hasMechanicalPulse = hasMechanicalPulse;
})(window.Enesthesia);
