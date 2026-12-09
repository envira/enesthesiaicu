/* ==========================================================================
   Enesthesia ICU Suite — Multi-Engine Sync (Local + WebRTC + Firebase Cloud)
   Includes REQUEST_STATE handshake, full sim/live sync, clock-skew correction,
   and Firebase quota-friendly write throttling.
   ========================================================================== */

window.Enesthesia = window.Enesthesia || {};

(function (E) {
  'use strict';

  var sessionCode = 'LOCAL';
  var isFaculty = true;
  var engine = 'webrtc'; // 'webrtc' | 'firebase' | 'local'
  var bc = null;
  var peer = null;
  var peerConns = [];
  var clientConn = null;
  var retryTimer = null;
  var fbDb = null;
  var fbUnsub = null;
  var fbLoaded = false;
  var onRemoteStateCb = null;
  var onStatusCb = null;
  var getStateCb = null;
  var lastLocalPushMs = 0;
  var lastFbPushMs = 0;
  var lastFbHash = '';

  function emitStatus(text, dotClass) {
    if (typeof onStatusCb === 'function') {
      onStatusCb(text, dotClass || 'dot-green');
    }
  }

  function hasFirebaseConfig() {
    var c = E.FIREBASE_CONFIG || {};
    return Boolean(c.apiKey && c.projectId);
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  function ensureFirebase() {
    if (fbDb) return Promise.resolve(fbDb);
    if (!hasFirebaseConfig()) {
      return Promise.reject(new Error('FIREBASE_CONFIG not configured in js/config.js'));
    }
    var chain = fbLoaded
      ? Promise.resolve()
      : loadScript('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js').then(function () {
          return loadScript('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-compat.js');
        });
    return chain.then(function () {
      fbLoaded = true;
      if (!window.firebase.apps.length) {
        window.firebase.initializeApp(E.FIREBASE_CONFIG);
      }
      fbDb = window.firebase.firestore();
      return fbDb;
    });
  }

  function cleanupTransports() {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (bc) { try { bc.close(); } catch (e) {} bc = null; }
    if (peer) { try { peer.destroy(); } catch (e) {} peer = null; }
    peerConns = [];
    clientConn = null;
    if (fbUnsub) { try { fbUnsub(); } catch (e) {} fbUnsub = null; }
    lastFbHash = '';
  }

  function serializeState(state) {
    return {
      hostNowMs: Date.now(),
      scenarioId: state.scenarioId,
      scenarioName: state.scenarioName,
      coupled: state.coupled,
      trendDurationSec: state.trendDurationSec,
      patient: state.patient,
      targetPatient: state.targetPatient,
      vent: state.vent,
      ventHold: state.ventHold,
      o2BoostUntilMs: state.o2BoostUntilMs,
      modules: state.modules,
      ibpScale: state.ibpScale,
      ibpZeroUntilMs: state.ibpZeroUntilMs,
      manual: state.manual,
      infusionDoses: state.infusionDoses,
      infusionEffect: state.infusionEffect,
      activeBoluses: state.activeBoluses,
      customDrugs: state.customDrugs,
      sim: state.sim,
      live: state.live,
      drugDeltas: state.drugDeltas,
      alarms: state.alarms,
      nibp: state.nibp,
      silenceUntilMs: state.silenceUntilMs,
      rowWeights: state.rowWeights,
      updatedAt: Date.now()
    };
  }

  // Adjust host epoch timestamps to local tablet clock to eliminate cross-device clock skew
  function normalizeIncomingTimestamps(payload) {
    if (!payload || typeof payload !== 'object' || !payload.hostNowMs) return payload;
    var offset = Date.now() - Number(payload.hostNowMs);
    var copy = JSON.parse(JSON.stringify(payload));
    if (Math.abs(offset) > 250) {
      if (copy.o2BoostUntilMs) copy.o2BoostUntilMs += offset;
      if (copy.ibpZeroUntilMs) copy.ibpZeroUntilMs += offset;
      if (copy.silenceUntilMs) copy.silenceUntilMs += offset;
      if (copy.ventHold && copy.ventHold.untilMs) copy.ventHold.untilMs += offset;
      if (Array.isArray(copy.activeBoluses)) {
        copy.activeBoluses.forEach(function (b) {
          if (b && b.givenAtMs) b.givenAtMs += offset;
        });
      }
    }
    return copy;
  }

  function deliverIncoming(payload) {
    if (typeof onRemoteStateCb === 'function' && payload) {
      onRemoteStateCb(normalizeIncomingTimestamps(payload));
    }
  }

  E.SyncManager = {
    getEngine: function () { return engine; },
    getSessionCode: function () { return sessionCode; },

    generateCode: function () {
      var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      var out = '';
      for (var i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
      return out;
    },

    connect: function (opts) {
      cleanupTransports();
      sessionCode = (opts.code || 'LOCAL').toUpperCase();
      isFaculty = !!opts.isFaculty;
      engine = opts.engine || 'webrtc';
      onRemoteStateCb = opts.onRemoteState || null;
      onStatusCb = opts.onStatus || null;
      getStateCb = opts.getState || null;

      // Always keep local BroadcastChannel active for zero-latency Popout Monitor tabs
      if ('BroadcastChannel' in window) {
        bc = new BroadcastChannel('enesthesia_icu_sync_' + sessionCode);
        bc.onmessage = function (ev) {
          if (!ev.data) return;
          if (isFaculty && ev.data.type === 'REQUEST_STATE' && typeof getStateCb === 'function') {
            bc.postMessage({ type: 'STATE', payload: serializeState(getStateCb()) });
          } else if (!isFaculty && ev.data.type === 'STATE') {
            deliverIncoming(ev.data.payload);
            if (engine === 'local') emitStatus('Local Synced', 'dot-green');
          }
        };
        if (!isFaculty) {
          // Immediately request current state from Faculty tab
          try { bc.postMessage({ type: 'REQUEST_STATE' }); } catch (e) {}
        }
      }

      if (engine === 'local') {
        emitStatus(isFaculty ? 'Local Tab Sync' : 'Local Synced', 'dot-green');
        if (isFaculty && typeof getStateCb === 'function') {
          this.broadcastState(getStateCb(), true);
        }
        return;
      }

      if (engine === 'webrtc') {
        if (typeof window.Peer === 'undefined') {
          emitStatus('Local Only (PeerJS offline)', 'dot-amber');
          return;
        }
        var hostPeerId = 'enesthesia-icu-' + sessionCode;

        if (isFaculty) {
          emitStatus('WebRTC Starting...', 'dot-amber');
          peer = new window.Peer(hostPeerId);
          peer.on('open', function () {
            emitStatus('WebRTC · 0 tablets', 'dot-green');
          });
          peer.on('connection', function (conn) {
            peerConns.push(conn);
            emitStatus('WebRTC · ' + peerConns.length + ' tablet' + (peerConns.length === 1 ? '' : 's'), 'dot-green');
            conn.on('open', function () {
              if (typeof getStateCb === 'function') {
                conn.send({ type: 'STATE', payload: serializeState(getStateCb()) });
              }
            });
            conn.on('data', function (msg) {
              if (msg && msg.type === 'REQUEST_STATE' && typeof getStateCb === 'function' && conn.open) {
                conn.send({ type: 'STATE', payload: serializeState(getStateCb()) });
              }
            });
            conn.on('close', function () {
              peerConns = peerConns.filter(function (c) { return c !== conn; });
              emitStatus('WebRTC · ' + peerConns.length + ' tablet' + (peerConns.length === 1 ? '' : 's'), 'dot-green');
            });
          });
          peer.on('error', function () {
            emitStatus('WebRTC Fallback (Local)', 'dot-amber');
          });
        } else {
          var attempts = 0;
          emitStatus('Connecting WebRTC...', 'dot-amber');
          peer = new window.Peer();

          function tryConnectHost() {
            if (!peer || peer.destroyed) return;
            attempts += 1;
            clientConn = peer.connect(hostPeerId, { reliable: true });
            clientConn.on('open', function () {
              emitStatus('WebRTC Connected', 'dot-green');
              try { clientConn.send({ type: 'REQUEST_STATE' }); } catch (e) {}
            });
            clientConn.on('data', function (msg) {
              if (msg && msg.type === 'STATE') {
                deliverIncoming(msg.payload);
              }
            });
            clientConn.on('close', function () {
              emitStatus('Host Disconnected', 'dot-red');
            });
          }

          peer.on('open', tryConnectHost);
          peer.on('error', function () {
            if (attempts < 3) {
              emitStatus('Retrying WebRTC (' + attempts + '/3)...', 'dot-amber');
              retryTimer = setTimeout(tryConnectHost, 2000);
            } else {
              emitStatus('Local / Check Code', 'dot-amber');
            }
          });
        }
        return;
      }

      if (engine === 'firebase') {
        if (!hasFirebaseConfig()) {
          emitStatus('Add Firebase Config in js/config.js', 'dot-amber');
          return;
        }
        emitStatus('Connecting Firebase...', 'dot-amber');
        var self = this;
        ensureFirebase().then(function (db) {
          var docRef = db.collection('enesthesia_sessions').doc(sessionCode);
          if (isFaculty) {
            emitStatus('Firebase Cloud Live', 'dot-cyan');
            if (typeof getStateCb === 'function') {
              self.broadcastState(getStateCb(), true);
            }
          } else {
            fbUnsub = docRef.onSnapshot(function (snap) {
              if (snap.exists) {
                emitStatus('Firebase Synced', 'dot-cyan');
                deliverIncoming(snap.data());
              } else {
                emitStatus('Waiting for Faculty...', 'dot-amber');
              }
            });
          }
        }).catch(function () {
          emitStatus('Firebase Error (Local Active)', 'dot-red');
        });
      }
    },

    broadcastState: function (state, force) {
      if (!isFaculty) return;
      var now = Date.now();
      var payload = null;

      // Local BroadcastChannel & WebRTC (fast ~200ms sync)
      if (force || now - lastLocalPushMs >= 200) {
        lastLocalPushMs = now;
        payload = serializeState(state);

        if (bc) {
          try { bc.postMessage({ type: 'STATE', payload: payload }); } catch (e) {}
        }

        if (engine === 'webrtc' && peerConns.length > 0) {
          peerConns.forEach(function (c) {
            if (c.open) {
              try { c.send({ type: 'STATE', payload: payload }); } catch (e) {}
            }
          });
        }
      }

      // Firebase Cloud Firestore (quota-friendly: immediate on force, else max once per 1.5s when changed)
      if (engine === 'firebase' && fbDb && (force || now - lastFbPushMs >= 1500)) {
        if (!payload) payload = serializeState(state);
        var hashObj = Object.assign({}, payload, { hostNowMs: 0, updatedAt: 0 });
        var hash = JSON.stringify(hashObj);
        if (force || hash !== lastFbHash) {
          lastFbHash = hash;
          lastFbPushMs = now;
          try {
            fbDb.collection('enesthesia_sessions').doc(sessionCode).set(payload, { merge: true });
          } catch (e) {}
        }
      }
    },

    buildShareUrl: function (targetView) {
      var base = window.location.origin + window.location.pathname;
      if (window.location.protocol === 'file:') {
        base = window.location.href.split('?')[0];
      }
      return base + '?session=' + encodeURIComponent(sessionCode) + '&view=' + encodeURIComponent(targetView || 'split') + '&sync=' + encodeURIComponent(engine);
    },

    renderQR: function (containerEl, urlText) {
      if (!containerEl) return;
      containerEl.innerHTML = '';
      if (typeof window.qrcode === 'function') {
        try {
          var qr = window.qrcode(0, 'M');
          qr.addData(urlText);
          qr.make();
          containerEl.innerHTML = qr.createSvgTag({ scalable: true, margin: 1 });
          return;
        } catch (e) {}
      }
      containerEl.innerHTML = '<div style="color:#0f172a;font-size:11px;font-weight:700;text-align:center;padding:8px;">QR Offline<br/>Use Code:<br/><span style="font-size:16px;font-family:monospace;">' + sessionCode + '</span></div>';
    },

    disconnect: cleanupTransports
  };
})(window.Enesthesia);
