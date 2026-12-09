/* ==========================================================================
   Enesthesia ICU Suite — Configuration, Scenarios, Drugs & Default State
   Edit FIREBASE_CONFIG below if you want Firebase Cloud Firestore syncing.
   ========================================================================== */

window.Enesthesia = window.Enesthesia || {};

(function (E) {
  'use strict';

  // ------------------------------------------------------------------------
  // OPTIONAL: Paste your Firebase Web App config here for Cloud Sync
  // ------------------------------------------------------------------------
  E.FIREBASE_CONFIG = {
    apiKey: '',
    authDomain: '',
    projectId: '',
    storageBucket: '',
    messagingSenderId: '',
    appId: ''
  };

  E.DEFAULT_ROW_WEIGHTS = {
    ecg: 1.15,
    spo2: 1.0,
    ibp: 1.05,
    etco2: 0.95,
    cvp: 0.8,
    nibp: 0.72
  };

  E.ROW_LABELS = {
    ecg: 'ECG (Lead II)',
    spo2: 'SpO₂ Pleth',
    ibp: 'IBP Arterial Line',
    etco2: 'EtCO₂ Capnography',
    cvp: 'CVP Trace',
    nibp: 'NIBP & Temp Bar'
  };

  E.RHYTHMS = [
    { id: 'NSR', label: 'Normal Sinus (NSR)', mechanical: true },
    { id: 'STACH', label: 'Sinus Tachycardia', mechanical: true },
    { id: 'SBRADY', label: 'Sinus Bradycardia', mechanical: true },
    { id: 'AFIB', label: 'Atrial Fibrillation', mechanical: true },
    { id: 'SVT', label: 'SVT (Narrow Complex)', mechanical: true },
    { id: 'STEMI', label: 'Anterior STEMI', mechanical: true },
    { id: 'VT', label: 'Ventricular Tach (VT)', mechanical: true },
    { id: 'VF', label: 'Ventricular Fib (VF)', mechanical: false },
    { id: 'PEA', label: 'PEA (Pulseless)', mechanical: false },
    { id: 'ASYSTOLE', label: 'Asystole (Flatline)', mechanical: false }
  ];

  // ------------------------------------------------------------------------
  // 8 PREDEFINED ICU SCENARIOS
  // ------------------------------------------------------------------------
  E.SCENARIOS = [
    {
      id: 'normal',
      name: 'Normal Post-Op Lungs',
      tag: 'Baseline · Stable',
      patient: { crs: 55, raw: 8, shunt: 8, vco2: 200, baseHco3: 24.0, baseLactate: 1.1, baseHr: 78, baseSbp: 122, baseDbp: 76, baseCvp: 7, baseDrive: 14, temp: 36.8, rhythm: 'NSR', ibpDamping: 'normal', capnoShape: 'auto' },
      vent: { mode: 'VC-CMV', fio2: 30, peep: 5, vt: 480, rr: 14, pinsp: 14, ps: 8, flow: 45, ti: 1.0 }
    },
    {
      id: 'ards',
      name: 'Severe ARDS',
      tag: 'Low Crs · High Shunt',
      patient: { crs: 24, raw: 11, shunt: 42, vco2: 235, baseHco3: 21.5, baseLactate: 2.6, baseHr: 112, baseSbp: 102, baseDbp: 62, baseCvp: 11, baseDrive: 26, temp: 38.4, rhythm: 'STACH', ibpDamping: 'normal', capnoShape: 'auto' },
      vent: { mode: 'VC-CMV', fio2: 80, peep: 14, vt: 380, rr: 22, pinsp: 22, ps: 12, flow: 55, ti: 0.9 }
    },
    {
      id: 'copd',
      name: 'COPD Exacerbation',
      tag: 'Auto-PEEP · Hypercapnia',
      patient: { crs: 68, raw: 24, shunt: 15, vco2: 220, baseHco3: 31.0, baseLactate: 1.5, baseHr: 104, baseSbp: 136, baseDbp: 82, baseCvp: 10, baseDrive: 22, temp: 37.6, rhythm: 'STACH', ibpDamping: 'normal', capnoShape: 'sharkfin' },
      vent: { mode: 'VC-CMV', fio2: 40, peep: 5, vt: 480, rr: 20, pinsp: 18, ps: 10, flow: 48, ti: 1.1 }
    },
    {
      id: 'asthma',
      name: 'Status Asthmaticus',
      tag: 'Severe Raw · Shark-Fin',
      patient: { crs: 52, raw: 33, shunt: 17, vco2: 230, baseHco3: 23.0, baseLactate: 2.4, baseHr: 124, baseSbp: 130, baseDbp: 84, baseCvp: 9, baseDrive: 28, temp: 37.1, rhythm: 'STACH', ibpDamping: 'normal', capnoShape: 'sharkfin' },
      vent: { mode: 'VC-CMV', fio2: 50, peep: 4, vt: 430, rr: 18, pinsp: 24, ps: 12, flow: 60, ti: 0.9 }
    },
    {
      id: 'pulm_edema',
      name: 'Cardiogenic Pulm Edema',
      tag: 'High CVP · Wet Lungs',
      patient: { crs: 30, raw: 14, shunt: 32, vco2: 215, baseHco3: 22.0, baseLactate: 2.2, baseHr: 116, baseSbp: 164, baseDbp: 98, baseCvp: 17, baseDrive: 25, temp: 36.7, rhythm: 'STACH', ibpDamping: 'normal', capnoShape: 'auto' },
      vent: { mode: 'PC-CMV', fio2: 70, peep: 10, vt: 440, rr: 20, pinsp: 18, ps: 12, flow: 50, ti: 1.0 }
    },
    {
      id: 'mucus_plug',
      name: 'Mucus Plug / Kinked ETT',
      tag: 'High Ppeak · Normal Pplat',
      interventionLabel: 'Suction & Unkink ETT',
      interventionPatch: { raw: 9, shunt: 9, baseHr: 84, baseSbp: 124, baseDbp: 76 },
      patient: { crs: 52, raw: 36, shunt: 22, vco2: 215, baseHco3: 24.0, baseLactate: 1.4, baseHr: 118, baseSbp: 138, baseDbp: 84, baseCvp: 9, baseDrive: 22, temp: 37.2, rhythm: 'STACH', ibpDamping: 'normal', capnoShape: 'sharkfin' },
      vent: { mode: 'VC-CMV', fio2: 50, peep: 5, vt: 480, rr: 16, pinsp: 18, ps: 10, flow: 50, ti: 1.0 }
    },
    {
      id: 'pneumo',
      name: 'Tension Pneumothorax',
      tag: 'Shock · High Ppeak & CVP',
      interventionLabel: 'Needle Decompression + ICD',
      interventionPatch: { crs: 48, raw: 10, shunt: 12, baseHr: 94, baseSbp: 114, baseDbp: 70, baseCvp: 8, ibpDamping: 'normal' },
      patient: { crs: 20, raw: 19, shunt: 38, vco2: 220, baseHco3: 20.0, baseLactate: 4.2, baseHr: 138, baseSbp: 74, baseDbp: 46, baseCvp: 18, baseDrive: 30, temp: 36.9, rhythm: 'STACH', ibpDamping: 'high_ppv', capnoShape: 'auto' },
      vent: { mode: 'VC-CMV', fio2: 80, peep: 8, vt: 450, rr: 20, pinsp: 22, ps: 10, flow: 50, ti: 1.0 }
    },
    {
      id: 'weaning',
      name: 'Weaning / SBT Trial',
      tag: 'PSV Mode · Live RSBI',
      patient: { crs: 58, raw: 8, shunt: 9, vco2: 195, baseHco3: 24.5, baseLactate: 1.0, baseHr: 82, baseSbp: 124, baseDbp: 74, baseCvp: 6, baseDrive: 16, temp: 36.8, rhythm: 'NSR', ibpDamping: 'normal', capnoShape: 'auto' },
      vent: { mode: 'PSV', fio2: 35, peep: 5, vt: 460, rr: 16, pinsp: 12, ps: 8, flow: 45, ti: 1.0 }
    }
  ];

  // ------------------------------------------------------------------------
  // 7 CONTINUOUS IV INFUSION PUMPS (responsive classroom PK/PD time constants)
  // ------------------------------------------------------------------------
  E.INFUSIONS = [
    {
      id: 'norepi',
      name: 'Norepinephrine',
      unit: 'mcg/kg/min',
      min: 0, max: 1.0, step: 0.05,
      desc: 'α1 vasoconstrictor · ↑SBP/DBP, reflex ↓HR',
      tauSec: 3.5,
      effectsAtMax: { hr: -14, sbp: 68, dbp: 42, cvp: 3, raw: 0, crs: 0, drive: 0, hco3: -1.0, lactate: 1.2, shunt: 0 }
    },
    {
      id: 'epi',
      name: 'Epinephrine',
      unit: 'mcg/kg/min',
      min: 0, max: 0.5, step: 0.02,
      desc: 'α/β agonist · ↑↑HR/BP, ↓Raw bronchodilation, β2 ↑Lactate',
      tauSec: 3.0,
      effectsAtMax: { hr: 52, sbp: 62, dbp: 24, cvp: 1, raw: -12, crs: 2, drive: 2, hco3: -3.2, lactate: 3.6, shunt: -2 }
    },
    {
      id: 'propofol',
      name: 'Propofol',
      unit: 'mcg/kg/min',
      min: 0, max: 100, step: 5,
      desc: 'IV hypnotic · ↓BP, ↓HR, ↓Spontaneous respiratory drive',
      tauSec: 4.0,
      effectsAtMax: { hr: -12, sbp: -36, dbp: -22, cvp: -2, raw: -2, crs: 1, drive: -14, hco3: 0, lactate: 0.2, shunt: 0 }
    },
    {
      id: 'fentanyl',
      name: 'Fentanyl',
      unit: 'mcg/hr',
      min: 0, max: 200, step: 25,
      desc: 'Opioid analgesic · ↓HR, strong ↓Resp drive (Naloxone reversible)',
      tauSec: 4.5,
      effectsAtMax: { hr: -16, sbp: -14, dbp: -8, cvp: 0, raw: 0, crs: 0, drive: -18, hco3: 0, lactate: 0, shunt: 0 }
    },
    {
      id: 'dexmed',
      name: 'Dexmedetomidine',
      unit: 'mcg/kg/hr',
      min: 0, max: 1.4, step: 0.1,
      desc: 'α2 agonist · Pronounced ↓HR/BP while preserving spontaneous drive',
      tauSec: 5.0,
      effectsAtMax: { hr: -28, sbp: -20, dbp: -12, cvp: 0, raw: 0, crs: 0, drive: -2, hco3: 0, lactate: 0, shunt: 0 }
    },
    {
      id: 'dobutamine',
      name: 'Dobutamine',
      unit: 'mcg/kg/min',
      min: 0, max: 20, step: 1,
      desc: 'β1 inotrope · ↑↑HR, ↑Pulse pressure, ↓CVP',
      tauSec: 3.5,
      effectsAtMax: { hr: 42, sbp: 30, dbp: -8, cvp: -4, raw: -2, crs: 2, drive: 0, hco3: 0.4, lactate: -0.6, shunt: -3 }
    },
    {
      id: 'cisatracurium',
      name: 'Cisatracurium (NMBA)',
      unit: 'mcg/kg/min',
      min: 0, max: 3.0, step: 0.5,
      desc: 'Paralytic · Abolishes spontaneous effort, improves Crs',
      tauSec: 4.0,
      effectsAtMax: { hr: 0, sbp: 0, dbp: 0, cvp: 0, raw: 0, crs: 5, drive: -40, hco3: 0, lactate: -0.3, shunt: -2 }
    }
  ];

  // ------------------------------------------------------------------------
  // 8 STAT IV BOLUSES & RESCUE MEDS
  // ------------------------------------------------------------------------
  E.BOLUSES = [
    {
      id: 'salbutamol',
      name: 'Salbutamol Neb',
      dose: '5 mg Neb',
      desc: '↓Raw · Bronchodilation (+HR)',
      durationSec: 180,
      effects: { hr: 18, sbp: 4, dbp: -4, raw: -12, crs: 2, drive: 0, hco3: -0.5, lactate: 0.6, shunt: -2, co2Bump: 0 }
    },
    {
      id: 'nahco3',
      name: 'NaHCO₃ 8.4%',
      dose: '50 mEq IV',
      desc: '↑HCO₃⁻ & pH · Transient ↑EtCO₂',
      durationSec: 160,
      effects: { hr: 4, sbp: 6, dbp: 3, raw: 0, crs: 0, drive: 0, hco3: 4.0, lactate: -0.2, shunt: 0, co2Bump: 8.0 }
    },
    {
      id: 'furosemide',
      name: 'Furosemide',
      dose: '40 mg IV',
      desc: 'Diuresis · ↓Shunt, ↓CVP, ↑Crs',
      durationSec: 220,
      effects: { hr: 5, sbp: -10, dbp: -6, cvp: -4, raw: -2, crs: 7, drive: -2, hco3: 0.8, lactate: 0, shunt: -10, co2Bump: 0 }
    },
    {
      id: 'fluid',
      name: 'Balanced Fluid',
      dose: '500 mL IV',
      desc: '↑Preload · ↑BP, ↓HR, ↓PPV',
      durationSec: 200,
      effects: { hr: -12, sbp: 18, dbp: 10, cvp: 3, raw: 0, crs: -1, drive: 0, hco3: 0.3, lactate: -0.4, shunt: 1, co2Bump: 0, ppvDelta: -6 }
    },
    {
      id: 'propofol_bolus',
      name: 'Propofol Bolus',
      dose: '100 mg IV',
      desc: 'Induction · ↓BP, ↓HR, ↓Resp Drive',
      durationSec: 90,
      effects: { hr: -10, sbp: -28, dbp: -16, cvp: -2, raw: -2, crs: 0, drive: -14, hco3: 0, lactate: 0, shunt: 0, co2Bump: 0 }
    },
    {
      id: 'rocuronium',
      name: 'Rocuronium',
      dose: '50 mg IV',
      desc: 'Intubation NMBA · Apnea (Drive 0)',
      durationSec: 240,
      effects: { hr: 6, sbp: 0, dbp: 0, cvp: 0, raw: 0, crs: 4, drive: -40, hco3: 0, lactate: 0, shunt: 0, co2Bump: 0 }
    },
    {
      id: 'atropine',
      name: 'Atropine',
      dose: '0.6 mg IV',
      desc: 'Anticholinergic · ↑↑HR & BP',
      durationSec: 150,
      effects: { hr: 34, sbp: 10, dbp: 5, cvp: 0, raw: -2, crs: 0, drive: 0, hco3: 0, lactate: 0, shunt: 0, co2Bump: 0 }
    },
    {
      id: 'naloxone',
      name: 'Naloxone',
      dose: '0.4 mg IV',
      desc: 'Reverses Fentanyl · ↑Drive & HR',
      durationSec: 180,
      reversesOpioid: true,
      effects: { hr: 16, sbp: 12, dbp: 6, cvp: 0, raw: 0, crs: 0, drive: 8, hco3: 0, lactate: 0, shunt: 0, co2Bump: 0 }
    }
  ];

  E.createInitialState = function () {
    var s = E.SCENARIOS[0];
    var infusionDoses = {};
    var infusionEffect = {};
    E.INFUSIONS.forEach(function (inf) {
      infusionDoses[inf.id] = 0;
      infusionEffect[inf.id] = 0;
    });

    return {
      scenarioId: s.id,
      scenarioName: s.name,
      coupled: true,
      trendDurationSec: 0,
      // Patient baseline physiological properties (can be trended)
      patient: Object.assign({}, s.patient),
      targetPatient: Object.assign({}, s.patient),
      // Ventilator settings
      vent: Object.assign({}, s.vent),
      ventHold: { type: null, untilMs: 0, pplat: 0, cstat: 0, totalPeep: 0, autoPeep: 0 },
      o2BoostUntilMs: 0,
      // Monitoring modules & IBP settings
      modules: { ecg: true, spo2: true, ibp: true, etco2: true, cvp: false },
      ibpScale: 180,
      ibpZeroUntilMs: 0,
      // Manual monitor overrides (used when coupled === false)
      manual: { hr: 78, spo2: 98, sbp: 122, dbp: 76, etco2: 38, rr: 14, cvp: 7, temp: 36.8 },
      // Pharmacology state
      infusionDoses: infusionDoses,
      infusionEffect: infusionEffect,
      activeBoluses: [],
      customDrugs: [],
      // Full-precision floating-point internal physiological integrators
      // (prevents integer-rounding Zeno freeze on 50ms physics steps)
      sim: {
        hr: 78.0,
        spo2: 98.0,
        sbp: 122.0,
        dbp: 76.0,
        etco2: 38.0,
        cvp: 7.0,
        ppv: 7.0,
        paco2: 40.0,
        pao2: 118.0,
        hco3: 24.0,
        lactate: 1.1
      },
      // Active net drug deltas for live inspection in Faculty Drugs tab
      drugDeltas: {
        hr: 0, sbp: 0, dbp: 0, cvp: 0, raw: 0, crs: 0,
        drive: 0, hco3: 0, lactate: 0, shunt: 0, co2Bump: 0, ppvDelta: 0
      },
      // Computed rounded display telemetry outputs
      live: {
        hr: 78, spo2: 98, sbp: 122, dbp: 76, map: 91, ppv: 7,
        etco2: 38, rr: 14, cvp: 7, temp: 36.8,
        rhythm: 'NSR', ibpDamping: 'normal', capnoShape: 'normal',
        // Vent computed telemetry
        ppeak: 21, pplat: 16, pmean: 9, drivingP: 11, autoPeep: 0.0, totalPeep: 5.0,
        vte: 480, mve: 6.7, rrTot: 14, cstat: 55, rawEff: 8, ieRatio: '1:2.3', rsbi: 32,
        effFio2: 30, tiEff: 1.0, teEff: 3.3, peakInspFlow: 45,
        // ABG computed outputs
        ph: 7.40, paco2: 40, hco3: 24.0, be: 0.0, lactate: 1.1, pao2: 118, pfRatio: 393
      },
      // NIBP cached snapshot
      nibp: { sbp: 120, dbp: 74, map: 89, timeStr: '--:--', cycling: false },
      // Alarms
      alarms: { level: 'none', messages: [], flashingBoxes: [] },
      silenceUntilMs: 0,
      // Visual height weights
      rowWeights: Object.assign({}, E.DEFAULT_ROW_WEIGHTS),
      // Sync metadata
      updatedAt: Date.now()
    };
  };
})(window.Enesthesia);
