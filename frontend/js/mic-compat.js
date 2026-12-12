/* ============================================================
   ASPIREX – Cross-browser microphone compatibility layer
   ------------------------------------------------------------
   Loaded before every other script so that the AI Interview UI
   (including the pre-built interview bundle) talks to a single,
   serialized getUserMedia implementation.

   Responsibilities:
   • Detect secure-context / mediaDevices support up-front.
   • Serialize getUserMedia calls so Chrome/Edge never abort each
     other when the camera preview and the mic recorder start at
     the same time (the classic "AbortError" -> "The microphone
     could not be started" failure).
   • Retry once on transient AbortError.
   • Track every stream we hand out and release it on page hide.
   • Map browser errors to clear, actionable instructions.
   • Expose a small programmatic API (window.AspirexMic) for the
     AI Interview module.

   This file intentionally renders NO on-page UI and performs NO
   microphone permission/device probing when the page loads. The
   browser prompt must only appear when the AI Interview actually
   asks for the microphone.
   ============================================================ */
(function () {
  "use strict";
  if (window.AspirexMic && window.AspirexMic.__installed) return;

  var LOG = "[AspirexMic]";

  var state = {
    supported: false,
    secure: false,
    permission: "unknown", // granted | denied | prompt | unknown
    devices: [],
    lastError: null,
    testing: false,
    level: 0
  };

  var listeners = [];
  var trackedStreams = [];
  var testStream = null;
  var testCtx = null;
  var testAnalyser = null;
  var testSource = null;
  var testRaf = null;

  function snapshot() {
    return {
      supported: state.supported,
      secure: state.secure,
      permission: state.permission,
      devices: state.devices.slice(),
      lastError: state.lastError,
      testing: state.testing,
      level: state.level
    };
  }

  function emit() {
    var current = snapshot();
    listeners.slice().forEach(function (fn) {
      try { fn(current); } catch (e) { /* listener errors must never break the app */ }
    });
  }

  function onState(fn) {
    if (typeof fn !== "function") return function () {};
    listeners.push(fn);
    fn(snapshot());
    return function () {
      var i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }

  function hasMediaDevices() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function isSecure() {
    // localhost is treated as a secure context by Chromium, so trust the flag.
    if (typeof window.isSecureContext === "boolean") return window.isSecureContext;
    var h = location.hostname;
    return location.protocol === "https:" || h === "localhost" || h === "127.0.0.1" || h === "[::1]";
  }

  function errorMessage(err) {
    var name = (err && err.name) || "";
    var msg = (err && err.message) || "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
      return "Microphone access is blocked. Click the padlock / site-settings icon in Chrome or Edge's address bar, set Microphone to \"Allow\", then start the interview again.";
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return "No microphone was found. Connect a microphone or headset, then start the interview again.";
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return "The microphone is busy in another app or tab. Close the other app/tab that is using it, then retry.";
    }
    if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") {
      return "The selected microphone does not support the requested settings. Try another device.";
    }
    if (name === "AbortError") {
      return "The microphone request was interrupted. Retry (only one AI Interview tab should be open).";
    }
    if (name === "TypeError" || /mediaDevices|getUserMedia/i.test(msg)) {
      return "Microphone access requires Chrome or Edge on https:// or http://localhost. Open the site at http://localhost:4000 (not a network IP address).";
    }
    return msg || "The microphone could not be started. Please retry.";
  }

  function classify(err) {
    return {
      name: (err && err.name) || "Error",
      message: errorMessage(err),
      raw: (err && err.message) || ""
    };
  }

  /* ---------- single, serialized getUserMedia gateway ---------- */
  var nativeGetUserMedia = null;
  var queue = Promise.resolve();
  var installed = false;

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function track(stream) {
    if (!stream) return;
    trackedStreams.push(stream);
    stream.getAudioTracks().forEach(function (track) {
      track.addEventListener("ended", function () {
        var i = trackedStreams.indexOf(stream);
        if (i >= 0) trackedStreams.splice(i, 1);
      });
    });
  }

  function stopTracked() {
    var streams = trackedStreams.splice(0, trackedStreams.length);
    streams.forEach(function (s) {
      try { s.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); } catch (e) {}
    });
  }

  function installGateway() {
    if (installed || !hasMediaDevices()) return;
    installed = true;
    nativeGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

    function serialized(constraints) {
      var run = function () {
        return nativeGetUserMedia(constraints).catch(function (err) {
          // A concurrent request (camera preview + recorder) can abort one
          // another in Chromium. Retry the aborted request once the queue
          // has drained.
          if (err && err.name === "AbortError") {
            return delay(180).then(function () { return nativeGetUserMedia(constraints); });
          }
          throw err;
        });
      };
      var p = queue.then(run, run);
      queue = p.then(function () {}, function () {});
      return p.then(function (stream) {
        track(stream);
        refreshPermission();
        return stream;
      }, function (err) {
        state.lastError = classify(err);
        if (state.lastError.name === "NotAllowedError" || state.lastError.name === "PermissionDeniedError") {
          state.permission = "denied";
        }
        emit();
        throw err;
      });
    }

    try {
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        writable: true,
        value: serialized
      });
    } catch (e) {
      try { navigator.mediaDevices.getUserMedia = serialized; } catch (e2) {}
    }
  }

  /* ---------- permission + device helpers ----------
     Only called after the interview actually requests a stream (or when the
     host calls AspirexMic.refresh()). Never invoked on page load. */
  function queryPermission() {
    if (navigator.permissions && navigator.permissions.query) {
      return navigator.permissions.query({ name: "microphone" }).then(function (status) {
        state.permission = status.state || "unknown";
        status.onchange = function () {
          state.permission = status.state || "unknown";
          if (state.permission === "granted") state.lastError = null;
          emit();
        };
        emit();
        return state.permission;
      }).catch(function () {
        state.permission = "unknown";
        emit();
        return state.permission;
      });
    }
    state.permission = "unknown";
    emit();
    return Promise.resolve(state.permission);
  }

  function listDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      state.devices = [];
      emit();
      return Promise.resolve([]);
    }
    return navigator.mediaDevices.enumerateDevices().then(function (devices) {
      state.devices = devices.filter(function (d) { return d.kind === "audioinput"; }).map(function (d, i) {
        return { deviceId: d.deviceId, label: d.label || ("Microphone " + (i + 1)) };
      });
      emit();
      return state.devices;
    }).catch(function () {
      state.devices = [];
      emit();
      return state.devices;
    });
  }

  function refreshPermission() {
    return Promise.all([queryPermission(), listDevices()]);
  }

  /* ---------- preflight / test API ---------- */
  function requestMic(options) {
    options = options || {};
    if (!hasMediaDevices()) {
      var e = new Error(errorMessage({ name: "TypeError" }));
      e.name = "NotSupportedError";
      return Promise.reject(e);
    }
    return navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1
      },
      video: false
    }).then(function (stream) {
      state.permission = "granted";
      state.lastError = null;
      emit();
      if (options.keepStream) return stream;
      stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
      return true;
    });
  }

  function startTest() {
    if (state.testing) return Promise.resolve(true);
    return requestMic({ keepStream: true }).then(function (stream) {
      testStream = stream;
      state.testing = true;
      if (window.AudioContext || window.webkitAudioContext) {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        testCtx = new Ctx();
        testSource = testCtx.createMediaStreamSource(stream);
        testAnalyser = testCtx.createAnalyser();
        testAnalyser.fftSize = 256;
        testSource.connect(testAnalyser);
        var data = new Uint8Array(testAnalyser.frequencyBinCount);
        var tick = function () {
          if (!state.testing || !testAnalyser) return;
          testAnalyser.getByteFrequencyData(data);
          var sum = 0;
          for (var i = 0; i < data.length; i++) sum += data[i];
          state.level = Math.min(100, Math.round((sum / data.length) * 1.4));
          emit();
          testRaf = requestAnimationFrame(tick);
        };
        tick();
      }
      emit();
      return true;
    }).catch(function (err) {
      state.lastError = classify(err);
      state.testing = false;
      emit();
      throw err;
    });
  }

  function stopTest() {
    state.testing = false;
    state.level = 0;
    if (testRaf) { cancelAnimationFrame(testRaf); testRaf = null; }
    if (testSource) { try { testSource.disconnect(); } catch (e) {} testSource = null; }
    if (testAnalyser) { try { testAnalyser.disconnect(); } catch (e) {} testAnalyser = null; }
    if (testCtx) { try { testCtx.close(); } catch (e) {} testCtx = null; }
    if (testStream) {
      try { testStream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
      testStream = null;
    }
    emit();
  }

  function cleanup() {
    stopTest();
    stopTracked();
  }

  state.supported = hasMediaDevices();
  state.secure = isSecure();

  // Wrap even if unsupported, so callers get a precise message later.
  installGateway();
  state.supported = hasMediaDevices();

  // No boot-time UI, permission query, or device enumeration. Listening for
  // hide/unload only releases streams that the interview already acquired.
  window.addEventListener("pagehide", cleanup);
  window.addEventListener("beforeunload", cleanup);
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) stopTest();
  });

  window.AspirexMic = {
    __installed: true,
    isSupported: function () { return state.supported && state.secure; },
    getState: snapshot,
    onState: onState,
    refresh: refreshPermission,
    request: requestMic,
    startTest: startTest,
    stopTest: stopTest,
    // Retained for backwards compatibility with older interview bundles.
    // It intentionally renders nothing now that the floating widget is gone.
    openPanel: function () {},
    describeError: function (err) { return errorMessage(err); },
    cleanup: cleanup
  };

  console.info(LOG, "compatibility layer installed", {
    supported: state.supported,
    secure: state.secure
  });
})();
