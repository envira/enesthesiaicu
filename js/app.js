/* ==========================================================================
   Enesthesia ICU Suite — Main UI Controller, Routing & Event Bindings
   ========================================================================== */

window.Enesthesia = window.Enesthesia || {};

(function (E) {
  'use strict';

  var state = E.createInitialState();
  var isWorkspaceOpen = false;
  var isFaculty = true;
  var currentViewMode = 'split'; // 'split' | 'monitor' | 'vent'
  var qrTargetView = 'split';
  var snapshots = [];
  var debriefLog = [];
  var rafId = null;
  var bgIntervalId = null;
  var lastFrameMs = performance.now();
  var lastUiPaintMs = 0;
  var lastPhysMs = performance.now();
  var resizeObs = null;

  function $(id) {
    return document.getElementById(id);
  }

  function formatClock(d) {
    var date = d || new Date();
    return [date.getHours(), date.getMinutes(), date.getSeconds()]
      .map(function (n) { return String(n).padStart(2, '0'); })
      .join(':');
  }

  function showToast(msg) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.add('hidden'); }, 2400);
  }

  function addLog(text) {
    debriefLog.unshift({ time: formatClock(), text: text });
    if (debriefLog.length > 200) debriefLog.pop();
    renderDebriefLog();
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { showToast('Copied to clipboard'); },
        function () { fallbackCopy(text); }
      );
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); showToast('Copied to clipboard'); } catch (e) {}
    document.body.removeChild(ta);
  }

  // ------------------------------------------------------------------------
  // PAGE ROUTING: LOBBY <-> WORKSPACE
  // ------------------------------------------------------------------------
  function startBackgroundSyncLoop() {
    if (bgIntervalId) clearInterval(bgIntervalId);
    // Keeps physiology & sync alive even when Faculty tab is in the background
    bgIntervalId = setInterval(function () {
      if (!isWorkspaceOpen) return;
      var nowPerf = performance.now();
      var nowMs = Date.now();
      if (isFaculty && (nowPerf - lastPhysMs) >= 350) {
        var dt = Math.min(0.6, (nowPerf - lastPhysMs) / 1000);
        lastPhysMs = nowPerf;
        E.stepPhysiology(state, dt, nowMs, false);
        E.SyncManager.broadcastState(state, false);
      }
    }, 450);
  }

  function enterWorkspace(opts) {
    isFaculty = opts.isFaculty !== false;
    currentViewMode = opts.view || 'split';
    var code = (opts.code || E.SyncManager.generateCode()).toUpperCase();
    var syncEngine = opts.syncEngine || 'webrtc';

    $('lobby-view').classList.add('hidden');
    $('workspace-view').classList.remove('hidden');
    document.body.classList.add('workspace-active');
    isWorkspaceOpen = true;

    $('ws-session-badge').textContent = code + (isFaculty ? ' · FAC' : ' · VIEW');
    $('faculty-pane').classList.toggle('hidden', !isFaculty);
    $('btn-toggle-faculty').classList.toggle('hidden', !isFaculty);
    $('btn-toggle-faculty').textContent = 'Hide Controls';
    $('btn-toggle-coupled').classList.toggle('hidden', !isFaculty);

    // Disable faculty-only ventilator mode switching on participant view
    document.querySelectorAll('#vent-mode-pills .mode-pill').forEach(function (p) {
      p.disabled = !isFaculty;
    });

    applyViewMode(currentViewMode);
    applyModuleVisibility();
    applyRowWeights();
    buildVentControls();
    updateCoupledButtonUI();

    try {
      var u = new URL(window.location.href);
      u.searchParams.set('session', code);
      u.searchParams.set('view', currentViewMode);
      u.searchParams.set('sync', syncEngine);
      if (isFaculty) u.searchParams.set('faculty', '1');
      else u.searchParams.delete('faculty');
      window.history.replaceState({}, '', u.toString());
    } catch (e) {}

    requestAnimationFrame(function () {
      E.WaveformManager.initWorkspace();
      E.WaveformManager.resizeAll();
      setupResizeObserver();
    });

    E.SyncManager.connect({
      code: code,
      isFaculty: isFaculty,
      engine: syncEngine,
      getState: function () { return state; },
      onRemoteState: function (payload) {
        applyRemotePayload(payload);
      },
      onStatus: function (text, dotClass) {
        $('sync-status-text').textContent = text;
        var dot = $('sync-status-dot');
        dot.className = 'dot ' + (dotClass || 'dot-green');
        var qrStatus = $('qr-sync-status');
        if (qrStatus) qrStatus.textContent = text;
      }
    });

    startBackgroundSyncLoop();
    addLog((isFaculty ? 'Faculty' : 'Participant') + ' session started (' + code + ' · ' + currentViewMode.toUpperCase() + ')');
    syncFacultyInputsFromState();
    paintTelemetry(Date.now());
  }

  function returnToLobby() {
    if (bgIntervalId) { clearInterval(bgIntervalId); bgIntervalId = null; }
    E.SyncManager.disconnect();
    isWorkspaceOpen = false;
    $('workspace-view').classList.add('hidden');
    $('lobby-view').classList.remove('hidden');
    document.body.classList.remove('workspace-active');
    try {
      var cleanUrl = window.location.href.split('?')[0];
      window.history.replaceState({}, '', cleanUrl);
    } catch (e) {}
    requestAnimationFrame(function () {
      if (E.WaveformManager.lobbyPreview) E.WaveformManager.lobbyPreview.resize();
    });
  }

  function updateCoupledButtonUI() {
    var btn = $('btn-toggle-coupled');
    if (btn) {
      btn.classList.toggle('active', !!state.coupled);
      btn.textContent = state.coupled ? 'Coupled' : 'Manual Mon';
    }
    var hint = $('override-hint');
    if (hint) {
      hint.textContent = state.coupled ? 'Auto-Coupled' : 'Manual Override Active';
    }
  }

  function applyRemotePayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    var prevModulesJson = JSON.stringify(state.modules);
    var prevVentMode = state.vent ? state.vent.mode : '';
    var prevVentJson = JSON.stringify(state.vent);

    var keys = [
      'scenarioId', 'scenarioName', 'coupled', 'trendDurationSec',
      'patient', 'targetPatient', 'vent', 'ventHold', 'o2BoostUntilMs',
      'modules', 'ibpScale', 'ibpZeroUntilMs', 'manual',
      'infusionDoses', 'infusionEffect', 'activeBoluses', 'customDrugs',
      'sim', 'live', 'drugDeltas', 'alarms',
      'nibp', 'silenceUntilMs', 'rowWeights'
    ];
    keys.forEach(function (k) {
      if (payload[k] !== undefined) state[k] = payload[k];
    });

    if ($('faculty-scenario-name') && state.scenarioName) {
      $('faculty-scenario-name').textContent = 'Scenario: ' + state.scenarioName;
    }

    updateCoupledButtonUI();
    applyRowWeights();

    if (JSON.stringify(state.modules) !== prevModulesJson) {
      applyModuleVisibility();
    }
    if (state.vent.mode !== prevVentMode || JSON.stringify(state.vent) !== prevVentJson) {
      buildVentControls();
    }

    paintTelemetry(Date.now());
  }

  // ------------------------------------------------------------------------
  // VIEW MODES, MODULES & DRAGGABLE FULL-HEIGHT ROW WEIGHTS
  // ------------------------------------------------------------------------
  function applyViewMode(mode) {
    currentViewMode = mode;
    var body = $('ws-body');
    body.classList.remove('mode-split', 'mode-monitor', 'mode-vent');
    body.classList.add('mode-' + mode);

    document.querySelectorAll('#view-mode-switch .seg-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === mode);
    });

    requestAnimationFrame(function () {
      E.WaveformManager.resizeAll();
    });
  }

  function applyModuleVisibility() {
    var orderedRows = ['ecg', 'spo2', 'ibp', 'etco2', 'cvp', 'nibp'];
    var visibleRows = [];

    orderedRows.forEach(function (key) {
      var el = $('row-' + key);
      if (!el) return;
      var show = (key === 'nibp') ? true : !!state.modules[key];
      el.classList.toggle('hidden', !show);
      if (show) visibleRows.push(key);
    });

    var resizers = document.querySelectorAll('.row-resizer');
    resizers.forEach(function (r) { r.classList.add('hidden'); });
    for (var i = 0; i < visibleRows.length - 1; i++) {
      var aboveKey = visibleRows[i];
      var belowKey = visibleRows[i + 1];
      var rowEl = $('row-' + aboveKey);
      var nextSib = rowEl ? rowEl.nextElementSibling : null;
      while (nextSib && !nextSib.classList.contains('row-resizer')) {
        nextSib = nextSib.nextElementSibling;
      }
      if (nextSib && nextSib.classList.contains('row-resizer')) {
        nextSib.dataset.above = aboveKey;
        nextSib.dataset.below = belowKey;
        nextSib.classList.remove('hidden');
      }
    }

    renderModuleToggles();
    renderHeightSliders();
    requestAnimationFrame(function () {
      E.WaveformManager.resizeAll();
    });
  }

  function applyRowWeights() {
    Object.keys(state.rowWeights).forEach(function (k) {
      var el = $('row-' + k);
      if (el) el.style.flex = state.rowWeights[k].toFixed(2) + ' 1 0%';
    });
  }

  function initRowResizers() {
    var activeDrag = null;

    document.querySelectorAll('.row-resizer').forEach(function (handle) {
      handle.addEventListener('pointerdown', function (ev) {
        ev.preventDefault();
        var above = handle.dataset.above;
        var below = handle.dataset.below;
        var elAbove = $('row-' + above);
        var elBelow = $('row-' + below);
        if (!elAbove || !elBelow) return;

        handle.classList.add('dragging');
        handle.setPointerCapture(ev.pointerId);
        activeDrag = {
          handle: handle,
          above: above,
          below: below,
          startY: ev.clientY,
          hAbove: elAbove.getBoundingClientRect().height,
          hBelow: elBelow.getBoundingClientRect().height,
          wAbove: state.rowWeights[above],
          wBelow: state.rowWeights[below]
        };
      });

      handle.addEventListener('pointermove', function (ev) {
        if (!activeDrag || activeDrag.handle !== handle) return;
        var dy = ev.clientY - activeDrag.startY;
        var totalH = Math.max(80, activeDrag.hAbove + activeDrag.hBelow);
        var totalW = activeDrag.wAbove + activeDrag.wBelow;
        var frac = (activeDrag.hAbove + dy) / totalH;
        frac = Math.max(0.18, Math.min(0.82, frac));

        state.rowWeights[activeDrag.above] = Number((totalW * frac).toFixed(2));
        state.rowWeights[activeDrag.below] = Number((totalW * (1 - frac)).toFixed(2));
        applyRowWeights();
        renderHeightSliders();
      });

      function endDrag() {
        if (!activeDrag || activeDrag.handle !== handle) return;
        handle.classList.remove('dragging');
        activeDrag = null;
        E.WaveformManager.resizeAll();
        E.SyncManager.broadcastState(state, true);
      }

      handle.addEventListener('pointerup', endDrag);
      handle.addEventListener('pointercancel', endDrag);
    });
  }

  function renderHeightSliders() {
    var wrap = $('heights-sliders-container');
    if (!wrap) return;
    wrap.innerHTML = '';
    Object.keys(E.ROW_LABELS).forEach(function (k) {
      if (k !== 'nibp' && !state.modules[k]) return;
      var val = state.rowWeights[k] || 1.0;
      var row = document.createElement('label');
      row.className = 'slider-row';
      row.innerHTML =
        '<span>' + E.ROW_LABELS[k] + ' <strong>' + val.toFixed(2) + '×</strong></span>' +
        '<input type="range" min="0.4" max="2.5" step="0.05" value="' + val + '" data-hkey="' + k + '" />';
      row.querySelector('input').addEventListener('input', function (e) {
        var nw = parseFloat(e.target.value);
        state.rowWeights[k] = nw;
        row.querySelector('strong').textContent = nw.toFixed(2) + '×';
        applyRowWeights();
        E.WaveformManager.resizeAll();
        E.SyncManager.broadcastState(state, false);
      });
      wrap.appendChild(row);
    });
  }

  function setupResizeObserver() {
    if (resizeObs) resizeObs.disconnect();
    if (typeof ResizeObserver === 'undefined') return;
    resizeObs = new ResizeObserver(function () {
      E.WaveformManager.resizeAll();
    });
    var mon = $('monitor-rows');
    var vent = $('vent-scalars');
    if (mon) resizeObs.observe(mon);
    if (vent) resizeObs.observe(vent);
  }

  // ------------------------------------------------------------------------
  // VENTILATOR BOTTOM CONTROL DIALS
  // ------------------------------------------------------------------------
  function buildVentControls() {
    var bar = $('vent-controls-bar');
    if (!bar) return;
    var v = state.vent;

    document.querySelectorAll('#vent-mode-pills .mode-pill').forEach(function (p) {
      p.classList.toggle('active', p.dataset.mode === v.mode);
    });

    var controls = [
      { key: 'fio2', label: 'FiO₂', unit: '%', min: 21, max: 100, step: 5 },
      { key: 'peep', label: 'PEEP', unit: 'cmH₂O', min: 0, max: 22, step: 1 }
    ];

    if (v.mode === 'VC-CMV') {
      controls.push({ key: 'vt', label: 'Vt', unit: 'mL', min: 250, max: 750, step: 20 });
      controls.push({ key: 'rr', label: 'RR', unit: '/min', min: 6, max: 36, step: 1 });
      controls.push({ key: 'flow', label: 'Flow', unit: 'L/m', min: 25, max: 85, step: 5 });
    } else if (v.mode === 'PC-CMV') {
      controls.push({ key: 'pinsp', label: 'ΔPinsp', unit: 'cmH₂O', min: 6, max: 32, step: 1 });
      controls.push({ key: 'rr', label: 'RR', unit: '/min', min: 6, max: 36, step: 1 });
      controls.push({ key: 'ti', label: 'Ti', unit: 'sec', min: 0.6, max: 2.0, step: 0.1 });
    } else if (v.mode === 'PRVC') {
      controls.push({ key: 'vt', label: 'Vt Target', unit: 'mL', min: 250, max: 750, step: 20 });
      controls.push({ key: 'rr', label: 'RR', unit: '/min', min: 6, max: 36, step: 1 });
      controls.push({ key: 'ti', label: 'Ti', unit: 'sec', min: 0.6, max: 2.0, step: 0.1 });
    } else {
      controls.push({ key: 'ps', label: 'PS', unit: 'cmH₂O', min: 2, max: 24, step: 1 });
    }

    bar.innerHTML = '';
    controls.forEach(function (c) {
      var val = v[c.key];
      var dial = document.createElement('div');
      dial.className = 'vent-dial' + (isFaculty ? '' : ' readonly');
      var disp = c.step < 1 ? Number(val).toFixed(1) : Math.round(val);

      if (!isFaculty) {
        dial.innerHTML =
          '<div class="vd-top"><span class="vd-lbl">SET ' + c.label + '</span></div>' +
          '<div class="vd-val">' + disp + ' <small>' + c.unit + '</small></div>';
        bar.appendChild(dial);
        return;
      }

      dial.innerHTML =
        '<div class="vd-top"><span class="vd-lbl">' + c.label + '</span><span class="vd-val">' + disp + ' <small>' + c.unit + '</small></span></div>' +
        '<div class="vd-step-row">' +
          '<button type="button" class="vd-btn" data-dir="-1">−</button>' +
          '<input type="range" min="' + c.min + '" max="' + c.max + '" step="' + c.step + '" value="' + val + '" />' +
          '<button type="button" class="vd-btn" data-dir="1">+</button>' +
        '</div>';

      var input = dial.querySelector('input');
      var valEl = dial.querySelector('.vd-val');

      function updateVal(nv) {
        nv = Math.max(c.min, Math.min(c.max, nv));
        if (c.step < 1) nv = Math.round(nv * 10) / 10;
        state.vent[c.key] = nv;
        input.value = nv;
        valEl.innerHTML = (c.step < 1 ? nv.toFixed(1) : Math.round(nv)) + ' <small>' + c.unit + '</small>';
        E.SyncManager.broadcastState(state, false);
      }

      input.addEventListener('input', function (e) { updateVal(parseFloat(e.target.value)); });
      input.addEventListener('change', function () {
        addLog('Vent ' + c.label + ' -> ' + state.vent[c.key] + ' ' + c.unit);
        E.SyncManager.broadcastState(state, true);
      });
      dial.querySelectorAll('.vd-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var dir = Number(btn.dataset.dir);
          updateVal(Number(state.vent[c.key]) + dir * c.step);
          addLog('Vent ' + c.label + ' -> ' + state.vent[c.key] + ' ' + c.unit);
          E.SyncManager.broadcastState(state, true);
        });
      });

      bar.appendChild(dial);
    });
  }

  // ------------------------------------------------------------------------
  // FACULTY CONSOLE RENDERERS (SCENARIOS, DRUGS, MONITOR, DEBRIEF)
  // ------------------------------------------------------------------------
  function renderScenarios() {
    var grid = $('scenario-grid');
    if (!grid) return;
    grid.innerHTML = '';

    E.SCENARIOS.forEach(function (sc) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'scenario-btn' + (state.scenarioId === sc.id ? ' active' : '');
      btn.innerHTML = '<strong>' + sc.name + '</strong><small>' + sc.tag + '</small>';
      btn.addEventListener('click', function () {
        loadScenario(sc);
      });
      grid.appendChild(btn);
    });
  }

  function loadScenario(sc) {
    state.scenarioId = sc.id;
    state.scenarioName = sc.name;
    state.coupled = true;
    updateCoupledButtonUI();

    state.targetPatient = Object.assign({}, sc.patient);
    state.vent = Object.assign({}, sc.vent);

    if (state.trendDurationSec === 0) {
      state.patient = Object.assign({}, sc.patient);
      E.stepPhysiology(state, 0.05, Date.now(), true);
    }

    $('faculty-scenario-name').textContent = 'Scenario: ' + sc.name;

    var intBox = $('scenario-intervention-box');
    var intBtn = $('btn-scenario-intervention');
    if (sc.interventionLabel) {
      intBox.classList.remove('hidden');
      intBtn.textContent = sc.interventionLabel;
      intBtn.onclick = function () {
        Object.assign(state.targetPatient, sc.interventionPatch);
        if (state.trendDurationSec === 0) {
          Object.assign(state.patient, sc.interventionPatch);
          E.stepPhysiology(state, 0.05, Date.now(), true);
        }
        intBox.classList.add('hidden');
        syncFacultyInputsFromState();
        addLog('Intervention performed: ' + sc.interventionLabel);
        showToast(sc.interventionLabel + ' applied');
        E.SyncManager.broadcastState(state, true);
      };
    } else {
      intBox.classList.add('hidden');
    }

    renderScenarios();
    buildVentControls();
    syncFacultyInputsFromState();
    paintTelemetry(Date.now());
    addLog('Loaded ICU Scenario: ' + sc.name + (state.trendDurationSec > 0 ? ' (' + state.trendDurationSec + 's trend)' : ''));
    showToast('Scenario: ' + sc.name);
    E.SyncManager.broadcastState(state, true);
  }

  function renderInfusions() {
    var wrap = $('infusion-list');
    if (!wrap) return;
    wrap.innerHTML = '';

    var all = E.INFUSIONS.concat((state.customDrugs || []).filter(function (d) { return d.type === 'infusion'; }));
    all.forEach(function (inf) {
      var dose = Number(state.infusionDoses[inf.id] || 0);
      var card = document.createElement('div');
      card.className = 'infusion-card' + (dose > 0 ? ' running' : '');
      card.innerHTML =
        '<div class="inf-top"><span class="inf-name">' + inf.name + '</span><span class="inf-dose">' + dose + ' ' + inf.unit + '</span></div>' +
        '<div class="inf-desc">' + (inf.desc || 'Custom IV infusion') + '</div>' +
        '<input type="range" min="' + inf.min + '" max="' + inf.max + '" step="' + inf.step + '" value="' + dose + '" />';

      var slider = card.querySelector('input');
      var doseEl = card.querySelector('.inf-dose');
      slider.addEventListener('input', function (e) {
        var v = parseFloat(e.target.value);
        state.infusionDoses[inf.id] = v;
        doseEl.textContent = v + ' ' + inf.unit;
        card.classList.toggle('running', v > 0);
        if (!state.coupled) {
          state.coupled = true;
          updateCoupledButtonUI();
          showToast('Switched to Coupled mode for live drug response');
        }
        E.SyncManager.broadcastState(state, false);
      });
      slider.addEventListener('change', function (e) {
        var v = parseFloat(e.target.value);
        addLog('Infusion ' + inf.name + ' set to ' + v + ' ' + inf.unit);
        E.SyncManager.broadcastState(state, true);
      });
      wrap.appendChild(card);
    });
  }

  function renderBoluses() {
    var grid = $('bolus-grid');
    if (!grid) return;
    grid.innerHTML = '';

    var all = E.BOLUSES.concat((state.customDrugs || []).filter(function (d) { return d.type === 'bolus'; }));
    all.forEach(function (b) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bolus-btn';
      btn.innerHTML = '<strong>' + b.name + ' (' + b.dose + ')</strong><small>' + (b.desc || 'Custom bolus') + '</small>';
      btn.addEventListener('click', function () {
        if (!state.coupled) {
          state.coupled = true;
          updateCoupledButtonUI();
        }
        state.activeBoluses.push({
          id: b.id,
          name: b.name,
          dose: b.dose,
          durationSec: b.durationSec || 120,
          reversesOpioid: !!b.reversesOpioid,
          effects: b.effects,
          givenAtMs: Date.now()
        });
        addLog('Administered Stat Med: ' + b.name + ' ' + b.dose);
        showToast('Given: ' + b.name + ' ' + b.dose);
        E.SyncManager.broadcastState(state, true);
      });
      grid.appendChild(btn);
    });
  }

  function renderCustomDrugsList() {
    var list = $('custom-drug-list');
    if (!list) return;
    list.innerHTML = '';
    if (!state.customDrugs.length) {
      list.innerHTML = '<div class="empty-hint">Add your own ICU drugs (e.g., Ketamine, Vasopressin, Esmolol).</div>';
      return;
    }
    state.customDrugs.forEach(function (d, idx) {
      var item = document.createElement('div');
      item.className = 'snapshot-item';
      item.innerHTML = '<span><strong>' + d.name + '</strong> (' + d.type + ' · ' + d.dose + ')</span><button type="button" class="btn btn-xs btn-ghost">Remove</button>';
      item.querySelector('button').addEventListener('click', function () {
        delete state.infusionDoses[d.id];
        delete state.infusionEffect[d.id];
        state.customDrugs.splice(idx, 1);
        renderCustomDrugsList();
        renderInfusions();
        renderBoluses();
        E.SyncManager.broadcastState(state, true);
      });
      list.appendChild(item);
    });
  }

  function renderRhythms() {
    var grid = $('rhythm-grid');
    if (!grid) return;
    grid.innerHTML = '';
    E.RHYTHMS.forEach(function (r) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rhythm-btn' + (state.targetPatient.rhythm === r.id ? ' active' : '');
      btn.textContent = r.label;
      btn.addEventListener('click', function () {
        state.targetPatient.rhythm = r.id;
        state.patient.rhythm = r.id;
        renderRhythms();
        addLog('Cardiac Rhythm -> ' + r.label);
        E.SyncManager.broadcastState(state, true);
      });
      grid.appendChild(btn);
    });
  }

  function renderModuleToggles() {
    var wrap = $('module-toggles');
    if (!wrap) return;
    wrap.innerHTML = '';
    var mods = [
      { key: 'ecg', label: 'ECG' },
      { key: 'spo2', label: 'SpO₂' },
      { key: 'ibp', label: 'IBP (ART)' },
      { key: 'etco2', label: 'EtCO₂' },
      { key: 'cvp', label: 'CVP' }
    ];
    mods.forEach(function (m) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mod-chip' + (state.modules[m.key] ? ' active' : '');
      btn.textContent = m.label + (state.modules[m.key] ? ' ON' : ' OFF');
      btn.addEventListener('click', function () {
        state.modules[m.key] = !state.modules[m.key];
        applyModuleVisibility();
        addLog('Module ' + m.label + (state.modules[m.key] ? ' enabled' : ' disabled'));
        E.SyncManager.broadcastState(state, true);
      });
      wrap.appendChild(btn);
    });
  }

  function renderSnapshots() {
    var list = $('snapshot-list');
    if (!list) return;
    list.innerHTML = '';
    if (!snapshots.length) {
      list.innerHTML = '<div class="empty-hint">No snapshots saved yet.</div>';
      return;
    }
    snapshots.forEach(function (snap, idx) {
      var row = document.createElement('div');
      row.className = 'snapshot-item';
      row.innerHTML = '<span>' + snap.label + '</span><div class="btn-group"><button type="button" class="btn btn-xs btn-secondary" data-act="load">Load</button><button type="button" class="btn btn-xs btn-ghost" data-act="del">&times;</button></div>';
      row.querySelector('[data-act="load"]').addEventListener('click', function () {
        applyRemotePayload(JSON.parse(JSON.stringify(snap.data)));
        syncFacultyInputsFromState();
        addLog('Restored Snapshot: ' + snap.label);
        E.SyncManager.broadcastState(state, true);
      });
      row.querySelector('[data-act="del"]').addEventListener('click', function () {
        snapshots.splice(idx, 1);
        renderSnapshots();
      });
      list.appendChild(row);
    });
  }

  function renderDebriefLog() {
    var wrap = $('debrief-log');
    if (!wrap) return;
    wrap.innerHTML = '';
    debriefLog.forEach(function (entry) {
      var div = document.createElement('div');
      div.className = 'log-entry';
      div.innerHTML = '<span class="log-time">[' + entry.time + ']</span><span>' + entry.text + '</span>';
      wrap.appendChild(div);
    });
  }

  function syncOverrideSlidersFromLive() {
    if (!isFaculty || !state.coupled) return;
    var activeEl = document.activeElement;
    var items = [
      ['rng-ov-hr', 'lbl-ov-hr', state.live.hr, ' bpm', false],
      ['rng-ov-spo2', 'lbl-ov-spo2', state.live.spo2, '%', false],
      ['rng-ov-sbp', 'lbl-ov-sbp', state.live.sbp, ' mmHg', false],
      ['rng-ov-dbp', 'lbl-ov-dbp', state.live.dbp, ' mmHg', false],
      ['rng-ov-etco2', 'lbl-ov-etco2', state.live.etco2, ' mmHg', false],
      ['rng-ov-cvp', 'lbl-ov-cvp', state.live.cvp, ' mmHg', false],
      ['rng-ov-temp', 'lbl-ov-temp', state.live.temp, '°C', true]
    ];
    items.forEach(function (it) {
      var rng = $(it[0]);
      var lbl = $(it[1]);
      if (!rng || !lbl || activeEl === rng) return;
      var val = it[4] ? Number(it[2]).toFixed(1) : Math.round(it[2]);
      rng.value = val;
      lbl.textContent = val + it[3];
    });
  }

  function syncFacultyInputsFromState() {
    var p = state.targetPatient;
    $('rng-mech-crs').value = Math.round(p.crs);
    $('lbl-mech-crs').textContent = Math.round(p.crs) + ' mL/cmH₂O';
    $('rng-mech-raw').value = Math.round(p.raw);
    $('lbl-mech-raw').textContent = Math.round(p.raw) + ' cmH₂O/L/s';
    $('rng-mech-shunt').value = Math.round(p.shunt);
    $('lbl-mech-shunt').textContent = Math.round(p.shunt) + '%';
    $('rng-mech-drive').value = Math.round(p.baseDrive);
    $('lbl-mech-drive').textContent = Math.round(p.baseDrive) + ' /min';

    $('sel-ibp-damping').value = p.ibpDamping || 'normal';
    $('sel-ibp-scale').value = String(state.ibpScale || 180);
    $('sel-capno-shape').value = p.capnoShape || 'auto';

    syncOverrideSlidersFromLive();
    renderRhythms();
    renderInfusions();
    renderBoluses();
    renderCustomDrugsList();
    renderScenarios();
  }

  // ------------------------------------------------------------------------
  // LIVE TELEMETRY DOM PAINTER (~5–6 Hz)
  // ------------------------------------------------------------------------
  function paintTelemetry(nowMs) {
    var L = state.live;
    var rObj = E.RHYTHMS.find(function (x) { return x.id === L.rhythm; }) || E.RHYTHMS[0];

    // Monitor readouts
    $('mon-rhythm-label').textContent = rObj.label;
    $('val-hr').textContent = state.modules.ecg ? (L.hr > 0 ? L.hr : '---') : 'OFF';
    $('val-spo2').textContent = (state.modules.spo2 && L.spo2 > 0) ? L.spo2 : '---';
    $('mon-spo2-sub').textContent = L.spo2 > 0 ? ('PI ' + Math.max(0.4, ((L.sbp - 45) / 22)).toFixed(1) + '%') : 'NO PULSE';

    // IBP readouts
    $('mon-ibp-scale-label').textContent = '0–' + state.ibpScale + ' mmHg';
    var ibpTag = $('mon-ibp-status-tag');
    if (nowMs < state.ibpZeroUntilMs) {
      ibpTag.textContent = 'ZEROING...';
      ibpTag.classList.remove('hidden');
      $('val-ibp').textContent = '0/0';
      $('val-map').textContent = '(0)';
    } else if (L.ibpDamping === 'line_off') {
      ibpTag.textContent = 'LINE OFF / CLOTTED';
      ibpTag.classList.remove('hidden');
      $('val-ibp').textContent = '---/---';
      $('val-map').textContent = '(---)';
    } else {
      if (L.ibpDamping !== 'normal') {
        ibpTag.textContent = L.ibpDamping.replace('_', ' ').toUpperCase();
        ibpTag.classList.remove('hidden');
      } else {
        ibpTag.classList.add('hidden');
      }
      var dispSbp = L.sbp;
      var dispDbp = L.dbp;
      if (L.ibpDamping === 'overdamped' && L.sbp > 0) {
        dispSbp = Math.round(L.map + (L.sbp - L.map) * 0.52);
        dispDbp = Math.round(L.map - (L.map - L.dbp) * 0.52);
      } else if (L.ibpDamping === 'underdamped' && L.sbp > 0) {
        dispSbp = Math.round(L.sbp + (L.sbp - L.dbp) * 0.25);
        dispDbp = Math.max(20, Math.round(L.dbp - 6));
      }
      $('val-ibp').textContent = L.sbp > 0 ? (dispSbp + '/' + dispDbp) : '---/---';
      $('val-map').textContent = L.map > 0 ? ('(' + L.map + ')') : '(---)';
    }
    $('val-ppv').textContent = 'PPV ' + L.ppv + '%';

    // EtCO2, CVP, NIBP, Temp
    $('val-etco2').textContent = L.rrTot > 0 ? L.etco2 : '0';
    $('val-rr').textContent = L.rr;
    $('mon-capno-label').textContent = '0–60 mmHg · ' + (L.capnoShape === 'sharkfin' ? 'Shark-Fin' : L.capnoShape === 'apnea' ? 'APNEA' : 'Normal');
    $('val-cvp').textContent = L.cvp;
    $('val-temp').textContent = L.temp.toFixed(1) + '°C';

    if (state.nibp.cycling) {
      $('val-nibp').textContent = 'CUFF...';
      $('val-nibp-map').textContent = '';
    } else {
      $('val-nibp').textContent = state.nibp.sbp + '/' + state.nibp.dbp;
      $('val-nibp-map').textContent = '(' + state.nibp.map + ') mmHg';
      $('val-nibp-time').textContent = '@ ' + state.nibp.timeStr;
    }

    // Live ABG Strip
    function setAbg(id, text, warn, crit) {
      var el = $(id);
      el.textContent = text;
      el.classList.remove('abg-warn', 'abg-crit');
      if (crit) el.classList.add('abg-crit');
      else if (warn) el.classList.add('abg-warn');
    }
    setAbg('abg-ph', L.ph.toFixed(2), L.ph < 7.35 || L.ph > 7.45, L.ph < 7.25 || L.ph > 7.55);
    setAbg('abg-paco2', L.paco2, L.paco2 < 35 || L.paco2 > 45, L.paco2 > 60 || L.paco2 < 25);
    setAbg('abg-hco3', L.hco3.toFixed(1), L.hco3 < 22 || L.hco3 > 26, L.hco3 < 16);
    setAbg('abg-be', (L.be >= 0 ? '+' : '') + L.be.toFixed(1), Math.abs(L.be) > 3, L.be < -8);
    setAbg('abg-lac', L.lactate.toFixed(1), L.lactate >= 2.0, L.lactate >= 4.0);
    setAbg('abg-pao2', L.pao2, L.pao2 < 75, L.pao2 < 60);
    setAbg('abg-pf', L.pfRatio, L.pfRatio < 300, L.pfRatio < 150);

    // Active IV Infusions & Boluses Strip + Live Net Drug Delta Bar
    var pills = [];
    var allInf = E.INFUSIONS.concat((state.customDrugs || []).filter(function (d) { return d.type === 'infusion'; }));
    allInf.forEach(function (inf) {
      var dose = Number(state.infusionDoses[inf.id] || 0);
      if (dose > 0) {
        pills.push('<span class="med-pill">' + inf.name + ' ' + dose + ' ' + inf.unit + '</span>');
      }
    });
    (state.activeBoluses || []).forEach(function (b) {
      var rem = Math.max(0, Math.round(b.durationSec - (nowMs - b.givenAtMs) / 1000));
      pills.push('<span class="med-pill bolus">' + b.name + ' (' + rem + 's)</span>');
    });
    var medsStrip = $('active-meds-strip');
    if (pills.length > 0) {
      medsStrip.classList.remove('hidden');
      $('active-meds-pills').innerHTML = pills.join('');
    } else {
      medsStrip.classList.add('hidden');
    }

    var deEl = $('drug-effects-vals');
    if (deEl && state.drugDeltas) {
      var dd = state.drugDeltas;
      var parts = [];
      function pushDelta(lbl, v, dec) {
        if (Math.abs(v) >= (dec ? 0.1 : 0.4)) {
          parts.push(lbl + ' ' + (v > 0 ? '+' : '') + (dec ? v.toFixed(1) : Math.round(v)));
        }
      }
      pushDelta('HR', dd.hr, false);
      pushDelta('SBP', dd.sbp, false);
      pushDelta('Raw', dd.raw, false);
      pushDelta('Crs', dd.crs, false);
      pushDelta('Drive', dd.drive, false);
      pushDelta('HCO₃', dd.hco3, true);
      pushDelta('Lac', dd.lactate, true);
      pushDelta('Shunt', dd.shunt, false);
      deEl.textContent = parts.length ? parts.join('  ·  ') : 'Baseline (no active meds)';
    }

    // Ventilator Telemetry
    $('vent-paw-scale').textContent = L.ppeak > 42 ? '0–65' : '0–45';
    $('vent-ppeak').textContent = L.ppeak;
    $('vent-pplat').textContent = L.pplat + ' / ' + L.drivingP;
    $('vent-peep-tot').textContent = state.vent.peep + ' / ' + L.autoPeep.toFixed(1);
    $('vent-vte').textContent = L.vte;
    $('vent-mve').textContent = L.mve.toFixed(1);
    $('vent-rr-ie').textContent = L.rrTot + ' · ' + L.ieRatio;
    $('vent-rsbi-line').textContent = state.vent.mode === 'PSV'
      ? ('RSBI ' + L.rsbi + ' · FiO₂ ' + L.effFio2 + '%')
      : ('Cstat ' + L.cstat + ' · Raw ' + L.rawEff);

    // Hold Maneuver Banner & O2 Boost button state
    var holdBanner = $('vent-hold-banner');
    if (state.ventHold.type === 'insp' && nowMs < state.ventHold.untilMs) {
      holdBanner.classList.remove('hidden');
      holdBanner.textContent = 'INSPIRATORY HOLD ACTIVE · Pplat: ' + Math.round(state.ventHold.pplat) + ' cmH₂O · Cstat: ' + Math.round(state.ventHold.cstat) + ' mL/cmH₂O · ΔP: ' + L.drivingP + ' cmH₂O';
    } else if (state.ventHold.type === 'exp' && nowMs < state.ventHold.untilMs) {
      holdBanner.classList.remove('hidden');
      holdBanner.textContent = 'EXPIRATORY HOLD ACTIVE · Total PEEP: ' + state.ventHold.totalPeep.toFixed(1) + ' cmH₂O · Auto-PEEP: ' + state.ventHold.autoPeep.toFixed(1) + ' cmH₂O';
    } else {
      holdBanner.classList.add('hidden');
    }

    var o2Btn = $('btn-o2-boost');
    if (nowMs < state.o2BoostUntilMs) {
      var secLeft = Math.ceil((state.o2BoostUntilMs - nowMs) / 1000);
      o2Btn.classList.add('active');
      o2Btn.textContent = '100% O₂ (' + secLeft + 's)';
    } else {
      o2Btn.classList.remove('active');
      o2Btn.textContent = '100% O₂';
    }

    // Alarm Banner + Flashing Parameter Boxes + Silence Countdown
    var silenced = nowMs < state.silenceUntilMs;
    var silenceBtn = $('btn-silence-alarms');
    if (silenced) {
      var sRem = Math.ceil((state.silenceUntilMs - nowMs) / 1000);
      var mm = Math.floor(sRem / 60);
      var ss = String(sRem % 60).padStart(2, '0');
      silenceBtn.textContent = 'Silenced ' + mm + ':' + ss;
      silenceBtn.classList.add('active');
    } else {
      silenceBtn.textContent = 'Silence';
      silenceBtn.classList.remove('active');
    }

    var banner = $('alarm-banner');
    if (!state.alarms || state.alarms.level === 'none') {
      banner.classList.add('hidden');
    } else {
      banner.classList.remove('hidden', 'warning', 'critical');
      banner.classList.add(state.alarms.level);
      $('alarm-level-badge').textContent = state.alarms.level === 'critical' ? 'CRITICAL' : 'WARNING';
      $('alarm-message-text').textContent = (state.alarms.messages || []).join('  ·  ');
    }

    var flashList = (state.alarms && state.alarms.flashingBoxes) ? state.alarms.flashingBoxes : [];
    ['ecg', 'spo2', 'ibp', 'etco2', 'cvp'].forEach(function (k) {
      var box = $('box-' + k);
      if (box) {
        box.classList.toggle('alarm-flash', flashList.indexOf(k) !== -1);
      }
    });

    syncOverrideSlidersFromLive();
    E.AudioEngine.tickAlarms(state.alarms ? state.alarms.level : 'none', silenced, nowMs);
  }

  // ------------------------------------------------------------------------
  // QR MODAL HELPER
  // ------------------------------------------------------------------------
  function refreshQrModal() {
    var code = E.SyncManager.getSessionCode();
    var eng = E.SyncManager.getEngine();
    $('qr-session-code').textContent = code;
    document.querySelectorAll('.engine-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.engine === eng);
    });
    document.querySelectorAll('#qr-view-picker .seg-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.qrview === qrTargetView);
    });
    var url = E.SyncManager.buildShareUrl(qrTargetView);
    $('qr-share-url').value = url;
    E.SyncManager.renderQR($('qr-canvas-container'), url);
  }

  // ------------------------------------------------------------------------
  // MAIN 60 FPS ANIMATION LOOP
  // ------------------------------------------------------------------------
  function loop(nowPerf) {
    var dt = Math.min(0.05, Math.max(0.001, (nowPerf - lastFrameMs) / 1000));
    lastFrameMs = nowPerf;
    var nowMs = Date.now();
    var tSec = nowPerf / 1000;

    if (isWorkspaceOpen) {
      if (nowPerf - lastPhysMs >= 50) {
        var physDt = Math.min(0.25, (nowPerf - lastPhysMs) / 1000);
        lastPhysMs = nowPerf;
        // Faculty runs authoritative physiology; participant also smoothly steps between packets
        E.stepPhysiology(state, physDt, nowMs, false);
      }
      E.WaveformManager.stepWorkspace(state, dt, tSec, nowMs);

      if (nowPerf - lastUiPaintMs >= 160) {
        lastUiPaintMs = nowPerf;
        paintTelemetry(nowMs);
        if (isFaculty) E.SyncManager.broadcastState(state, false);
      }
    } else if (E.WaveformManager.lobbyPreview) {
      E.WaveformManager.lobbyPreview.step(tSec, dt);
    }

    rafId = requestAnimationFrame(loop);
  }

  // ------------------------------------------------------------------------
  // EVENT BINDINGS
  // ------------------------------------------------------------------------
  function bindEvents() {
    // Lobby actions
    $('btn-quick-demo').addEventListener('click', function () {
      enterWorkspace({ isFaculty: true, view: 'split', syncEngine: 'webrtc' });
    });
    $('btn-create-split').addEventListener('click', function () {
      enterWorkspace({ isFaculty: true, view: 'split', syncEngine: 'webrtc' });
    });
    $('btn-create-monitor').addEventListener('click', function () {
      enterWorkspace({ isFaculty: true, view: 'monitor', syncEngine: 'webrtc' });
    });
    $('btn-create-vent').addEventListener('click', function () {
      enterWorkspace({ isFaculty: true, view: 'vent', syncEngine: 'webrtc' });
    });

    $('join-session-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var code = $('join-code-input').value.trim().toUpperCase();
      if (!code) { showToast('Enter a session code'); return; }
      enterWorkspace({
        isFaculty: false,
        code: code,
        view: $('join-view-select').value,
        syncEngine: $('join-sync-select').value
      });
    });

    $('btn-open-about').addEventListener('click', function () {
      $('about-modal').classList.remove('hidden');
    });
    $('btn-open-sync-help').addEventListener('click', function () {
      $('about-modal').classList.remove('hidden');
    });

    document.querySelectorAll('[data-close]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        $(btn.dataset.close).classList.add('hidden');
      });
    });
    document.querySelectorAll('.modal-backdrop').forEach(function (bg) {
      bg.addEventListener('click', function (e) {
        if (e.target === bg) bg.classList.add('hidden');
      });
    });

    // Workspace Top Bar
    $('btn-back-home').addEventListener('click', returnToLobby);

    document.querySelectorAll('#view-mode-switch .seg-btn').forEach(function (b) {
      b.addEventListener('click', function () { applyViewMode(b.dataset.view); });
    });

    $('btn-toggle-coupled').addEventListener('click', function () {
      state.coupled = !state.coupled;
      updateCoupledButtonUI();
      if (!state.coupled) {
        state.manual = {
          hr: state.live.hr, spo2: state.live.spo2, sbp: state.live.sbp, dbp: state.live.dbp,
          etco2: state.live.etco2, rr: state.live.rr, cvp: state.live.cvp, temp: state.live.temp
        };
      }
      addLog('Monitor mode -> ' + (state.coupled ? 'Physiology Coupled' : 'Manual Override'));
      E.SyncManager.broadcastState(state, true);
    });

    // Audio & Volume Controls
    $('btn-audio-toggle').addEventListener('click', function () {
      var on = E.AudioEngine.toggle();
      var b = $('btn-audio-toggle');
      b.textContent = on ? 'Audio On' : 'Audio Off';
      b.classList.toggle('active', on);
      if (on) E.AudioEngine.playPulseBeep(state.live.spo2 || 98, true);
    });

    function togglePopover(id) {
      ['volume-popover', 'heights-popover'].forEach(function (pid) {
        if (pid === id) $(pid).classList.toggle('hidden');
        else $(pid).classList.add('hidden');
      });
    }

    $('btn-volume-popover').addEventListener('click', function (e) {
      e.stopPropagation();
      togglePopover('volume-popover');
    });
    $('btn-heights-popover').addEventListener('click', function (e) {
      e.stopPropagation();
      renderHeightSliders();
      togglePopover('heights-popover');
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.popover-anchor')) {
        $('volume-popover').classList.add('hidden');
        $('heights-popover').classList.add('hidden');
      }
    });

    $('rng-vol-master').addEventListener('input', function (e) {
      var pct = Number(e.target.value);
      E.AudioEngine.setVolumes({ master: pct / 100 });
      $('lbl-vol-master').textContent = pct + '%';
      $('vol-pct-label').textContent = pct + '%';
    });
    $('rng-vol-qrs').addEventListener('input', function (e) {
      var pct = Number(e.target.value);
      E.AudioEngine.setVolumes({ qrs: pct / 100 });
      $('lbl-vol-qrs').textContent = pct + '%';
    });
    $('rng-vol-alarm').addEventListener('input', function (e) {
      var pct = Number(e.target.value);
      E.AudioEngine.setVolumes({ alarm: pct / 100 });
      $('lbl-vol-alarm').textContent = pct + '%';
    });
    $('btn-test-pulse').addEventListener('click', function () { E.AudioEngine.testPulse(); });
    $('btn-test-alarm').addEventListener('click', function () { E.AudioEngine.testAlarm(); });

    $('btn-silence-alarms').addEventListener('click', function () {
      if (Date.now() < state.silenceUntilMs) {
        state.silenceUntilMs = 0;
        addLog('Alarm silence cancelled');
      } else {
        state.silenceUntilMs = Date.now() + 120000;
        addLog('Alarms silenced for 2 minutes');
      }
      E.SyncManager.broadcastState(state, true);
    });

    $('btn-reset-heights').addEventListener('click', function () {
      state.rowWeights = Object.assign({}, E.DEFAULT_ROW_WEIGHTS);
      applyRowWeights();
      renderHeightSliders();
      E.WaveformManager.resizeAll();
      E.SyncManager.broadcastState(state, true);
    });

    $('btn-toggle-faculty').addEventListener('click', function () {
      var p = $('faculty-pane');
      var hidden = p.classList.toggle('hidden');
      $('btn-toggle-faculty').textContent = hidden ? 'Show Controls' : 'Hide Controls';
      requestAnimationFrame(function () { E.WaveformManager.resizeAll(); });
    });

    $('btn-fullscreen').addEventListener('click', function () {
      if (!document.fullscreenElement) {
        var req = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
        if (req) {
          req.call(document.documentElement).catch(function () { showToast('Fullscreen blocked by browser'); });
        }
      } else {
        var ex = document.exitFullscreen || document.webkitExitFullscreen;
        if (ex) ex.call(document);
      }
    });
    document.addEventListener('fullscreenchange', function () {
      $('btn-fullscreen').textContent = document.fullscreenElement ? 'Exit Full' : 'Fullscreen';
      setTimeout(function () { E.WaveformManager.resizeAll(); }, 120);
    });

    // Bedside Actions: Cycle NIBP, Zero IBP
    $('btn-cycle-nibp').addEventListener('click', function () {
      if (state.nibp.cycling) return;
      state.nibp.cycling = true;
      showToast('Cycling NIBP cuff...');
      setTimeout(function () {
        state.nibp.cycling = false;
        state.nibp.sbp = state.live.sbp;
        state.nibp.dbp = state.live.dbp;
        state.nibp.map = state.live.map;
        state.nibp.timeStr = formatClock().slice(0, 5);
        addLog('NIBP cycled: ' + state.nibp.sbp + '/' + state.nibp.dbp + ' (' + state.nibp.map + ')');
        E.SyncManager.broadcastState(state, true);
      }, 2200);
    });

    function triggerZeroIbp() {
      state.ibpZeroUntilMs = Date.now() + 2600;
      addLog('IBP arterial transducer zeroed to atmosphere');
      showToast('Zeroing arterial transducer...');
      E.SyncManager.broadcastState(state, true);
    }
    $('btn-bedside-zero-ibp').addEventListener('click', triggerZeroIbp);
    $('btn-faculty-zero-ibp').addEventListener('click', triggerZeroIbp);

    // Ventilator Modes & Maneuvers
    document.querySelectorAll('#vent-mode-pills .mode-pill').forEach(function (pill) {
      pill.addEventListener('click', function () {
        if (!isFaculty) return;
        state.vent.mode = pill.dataset.mode;
        buildVentControls();
        addLog('Ventilator Mode -> ' + state.vent.mode);
        E.SyncManager.broadcastState(state, true);
      });
    });

    $('btn-insp-hold').addEventListener('click', function () {
      state.ventHold = { type: 'insp', untilMs: Date.now() + 2800, pplat: state.live.pplat, cstat: state.live.cstat, totalPeep: state.live.totalPeep, autoPeep: state.live.autoPeep };
      addLog('Inspiratory Hold -> Pplat ' + state.live.pplat + ' cmH₂O, Cstat ' + state.live.cstat);
      E.SyncManager.broadcastState(state, true);
    });

    $('btn-exp-hold').addEventListener('click', function () {
      state.ventHold = { type: 'exp', untilMs: Date.now() + 2800, pplat: state.live.pplat, cstat: state.live.cstat, totalPeep: state.live.totalPeep, autoPeep: state.live.autoPeep };
      addLog('Expiratory Hold -> Total PEEP ' + state.live.totalPeep.toFixed(1) + ', Auto-PEEP ' + state.live.autoPeep.toFixed(1));
      E.SyncManager.broadcastState(state, true);
    });

    $('btn-o2-boost').addEventListener('click', function () {
      if (Date.now() < state.o2BoostUntilMs) {
        state.o2BoostUntilMs = 0;
        addLog('100% O₂ boost stopped');
      } else {
        state.o2BoostUntilMs = Date.now() + 60000;
        addLog('100% O₂ boost activated (60s)');
      }
      E.SyncManager.broadcastState(state, true);
    });

    $('btn-toggle-loops').addEventListener('click', function () {
      var box = $('vent-loops');
      var hidden = box.classList.toggle('hidden');
      E.WaveformManager.loopsVisible = !hidden;
      $('btn-toggle-loops').classList.toggle('active', !hidden);
      requestAnimationFrame(function () { E.WaveformManager.resizeAll(); });
    });

    // Faculty Tabs
    document.querySelectorAll('#faculty-tabs .ftab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        document.querySelectorAll('#faculty-tabs .ftab').forEach(function (t) { t.classList.remove('active'); });
        tab.classList.add('active');
        ['scenarios', 'drugs', 'monitor', 'debrief'].forEach(function (name) {
          $('tab-' + name).classList.toggle('hidden', tab.dataset.tab !== name);
        });
      });
    });

    // Trend Speed Pills
    document.querySelectorAll('#trend-speed-pills .mini-pill').forEach(function (p) {
      p.addEventListener('click', function () {
        document.querySelectorAll('#trend-speed-pills .mini-pill').forEach(function (x) { x.classList.remove('active'); });
        p.classList.add('active');
        state.trendDurationSec = Number(p.dataset.sec);
      });
    });

    // Direct Lung Mechanics Sliders
    function bindMech(rngId, lblId, key, suffix) {
      $(rngId).addEventListener('input', function (e) {
        var v = Number(e.target.value);
        state.targetPatient[key] = v;
        if (state.trendDurationSec === 0) state.patient[key] = v;
        $(lblId).textContent = v + suffix;
        E.SyncManager.broadcastState(state, false);
      });
    }
    bindMech('rng-mech-crs', 'lbl-mech-crs', 'crs', ' mL/cmH₂O');
    bindMech('rng-mech-raw', 'lbl-mech-raw', 'raw', ' cmH₂O/L/s');
    bindMech('rng-mech-shunt', 'lbl-mech-shunt', 'shunt', '%');
    bindMech('rng-mech-drive', 'lbl-mech-drive', 'baseDrive', ' /min');

    // Drugs: Stop All Infusions & Custom Drug Designer
    $('btn-stop-all-pumps').addEventListener('click', function () {
      Object.keys(state.infusionDoses).forEach(function (k) { state.infusionDoses[k] = 0; });
      renderInfusions();
      addLog('All IV infusions stopped');
      showToast('All pumps stopped');
      E.SyncManager.broadcastState(state, true);
    });

    $('btn-toggle-custom-drug').addEventListener('click', function () {
      $('custom-drug-form').classList.toggle('hidden');
    });
    $('btn-cancel-custom-drug').addEventListener('click', function () {
      $('custom-drug-form').classList.add('hidden');
    });
    $('cd-type').addEventListener('change', function (e) {
      $('cd-dose').placeholder = e.target.value === 'infusion' ? 'e.g. mcg/kg/min' : 'e.g. 50 mg IV';
    });
    $('custom-drug-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var name = $('cd-name').value.trim();
      var type = $('cd-type').value;
      var dose = $('cd-dose').value.trim();
      if (!name || !dose) return;

      var eff = {
        hr: Number($('cd-hr').value) || 0,
        sbp: Number($('cd-sbp').value) || 0,
        dbp: Math.round((Number($('cd-sbp').value) || 0) * 0.55),
        raw: Number($('cd-raw').value) || 0,
        crs: Number($('cd-crs').value) || 0,
        drive: Number($('cd-drive').value) || 0,
        hco3: Number($('cd-hco3').value) || 0,
        lactate: Number($('cd-lac').value) || 0,
        shunt: Number($('cd-shunt').value) || 0
      };

      var id = 'custom_' + Date.now();
      var drugObj = {
        id: id,
        name: name,
        type: type,
        dose: dose,
        unit: dose,
        min: 0,
        max: 10,
        step: 1,
        tauSec: 3.5,
        durationSec: Number($('cd-duration').value) || 120,
        desc: 'Custom ICU ' + type,
        effects: eff,
        effectsAtMax: eff
      };

      state.customDrugs.push(drugObj);
      if (type === 'infusion') {
        state.infusionDoses[id] = 0;
        state.infusionEffect[id] = 0;
      }
      $('custom-drug-form').reset();
      $('custom-drug-form').classList.add('hidden');
      renderCustomDrugsList();
      renderInfusions();
      renderBoluses();
      addLog('Added Custom Drug: ' + name + ' (' + type + ')');
      showToast('Custom drug "' + name + '" added');
      E.SyncManager.broadcastState(state, true);
    });

    // Monitor Tab: IBP Damping, Scale, Capno Shape & Direct Overrides
    $('sel-ibp-damping').addEventListener('change', function (e) {
      state.targetPatient.ibpDamping = e.target.value;
      state.patient.ibpDamping = e.target.value;
      addLog('IBP waveform -> ' + e.target.value);
      E.SyncManager.broadcastState(state, true);
    });
    $('sel-ibp-scale').addEventListener('change', function (e) {
      state.ibpScale = Number(e.target.value);
      E.SyncManager.broadcastState(state, true);
    });
    $('sel-capno-shape').addEventListener('change', function (e) {
      state.targetPatient.capnoShape = e.target.value;
      state.patient.capnoShape = e.target.value;
      E.SyncManager.broadcastState(state, true);
    });

    function bindOverride(rngId, lblId, manKey, baseKey, suffix) {
      $(rngId).addEventListener('input', function (e) {
        var v = parseFloat(e.target.value);
        $(lblId).textContent = (manKey === 'temp' ? v.toFixed(1) : Math.round(v)) + suffix;
        state.manual[manKey] = v;
        if (baseKey) {
          state.targetPatient[baseKey] = v;
          if (state.trendDurationSec === 0) state.patient[baseKey] = v;
        }
        if (manKey === 'spo2' || manKey === 'etco2') {
          if (state.coupled) {
            state.coupled = false;
            updateCoupledButtonUI();
          }
        }
        E.SyncManager.broadcastState(state, false);
      });
    }
    bindOverride('rng-ov-hr', 'lbl-ov-hr', 'hr', 'baseHr', ' bpm');
    bindOverride('rng-ov-spo2', 'lbl-ov-spo2', 'spo2', null, '%');
    bindOverride('rng-ov-sbp', 'lbl-ov-sbp', 'sbp', 'baseSbp', ' mmHg');
    bindOverride('rng-ov-dbp', 'lbl-ov-dbp', 'dbp', 'baseDbp', ' mmHg');
    bindOverride('rng-ov-etco2', 'lbl-ov-etco2', 'etco2', null, ' mmHg');
    bindOverride('rng-ov-cvp', 'lbl-ov-cvp', 'cvp', 'baseCvp', ' mmHg');
    bindOverride('rng-ov-temp', 'lbl-ov-temp', 'temp', 'temp', '°C');

    // Snapshots
    $('btn-save-snapshot').addEventListener('click', function () {
      var label = state.scenarioName + ' · ' + formatClock();
      snapshots.unshift({ label: label, data: JSON.parse(JSON.stringify(state)) });
      renderSnapshots();
      showToast('Snapshot saved');
    });

    // Debrief Log Actions
    $('btn-add-note').addEventListener('click', function () {
      var inp = $('debrief-note-input');
      var txt = inp.value.trim();
      if (!txt) return;
      addLog('NOTE: ' + txt);
      inp.value = '';
    });
    $('btn-clear-log').addEventListener('click', function () {
      debriefLog = [];
      renderDebriefLog();
    });
    $('btn-export-log').addEventListener('click', function () {
      var lines = ['ENESTHESIA ICU SIMULATION — DEBRIEF LOG', 'Session: ' + E.SyncManager.getSessionCode(), 'Exported: ' + new Date().toLocaleString(), '----------------------------------------'];
      debriefLog.slice().reverse().forEach(function (e) { lines.push('[' + e.time + '] ' + e.text); });
      var blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'enesthesia_debrief_' + E.SyncManager.getSessionCode() + '.txt';
      a.click();
    });

    // Popout & QR Sync Modal
    $('btn-popout-monitor').addEventListener('click', function () {
      var url = E.SyncManager.buildShareUrl(currentViewMode);
      window.open(url, '_blank');
    });

    function openQrModal() {
      refreshQrModal();
      $('qr-modal').classList.remove('hidden');
    }
    $('btn-open-qr').addEventListener('click', openQrModal);
    $('btn-faculty-qr').addEventListener('click', openQrModal);

    document.querySelectorAll('.engine-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var eng = btn.dataset.engine;
        E.SyncManager.connect({
          code: E.SyncManager.getSessionCode(),
          isFaculty: isFaculty,
          engine: eng,
          getState: function () { return state; },
          onRemoteState: applyRemotePayload,
          onStatus: function (text, dotClass) {
            $('sync-status-text').textContent = text;
            $('sync-status-dot').className = 'dot ' + (dotClass || 'dot-green');
            $('qr-sync-status').textContent = text;
          }
        });
        refreshQrModal();
      });
    });

    document.querySelectorAll('#qr-view-picker .seg-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        qrTargetView = btn.dataset.qrview;
        refreshQrModal();
      });
    });

    $('btn-copy-share-url').addEventListener('click', function () {
      copyText($('qr-share-url').value);
    });

    window.addEventListener('resize', function () {
      E.WaveformManager.resizeAll();
    });
  }

  // ------------------------------------------------------------------------
  // BOOTSTRAP
  // ------------------------------------------------------------------------
  document.addEventListener('DOMContentLoaded', function () {
    E.WaveformManager.initLobby();
    initRowResizers();
    bindEvents();

    var params = new URLSearchParams(window.location.search);
    var code = params.get('session');
    if (code) {
      enterWorkspace({
        code: code,
        isFaculty: params.get('faculty') === '1',
        view: params.get('view') || 'split',
        syncEngine: params.get('sync') || 'webrtc'
      });
    }

    rafId = requestAnimationFrame(loop);
  });
})(window.Enesthesia);
