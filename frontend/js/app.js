/* ============================================
   ASPIREX – Master Application Logic
   Navigation, State, Course Detail, Roadmaps,
   Notes, Recordings, Practice, Mock Tests, AI Interview, Dashboard
   ============================================ */
(function () {
  "use strict";

  // ── Tab / Routing Configuration ───────────
  var tabs = [
    "home",
    "courses",
    "course-detail",
    "roadmaps",
    "roadmap-detail",
    "notes",
    "recordings",
    "practice",
    "mocktests",
    "mockinterview",
    "dashboard"
  ];
  var cur = "home";
  window._currentTab = cur;

  // ── Helper Utilities ──────────────────────
  function $(id) { return document.getElementById(id); }
  function E(x) {
    return String(x == null ? "" : x).replace(/[\u0026\u003c\u003e\"']/g, function (c) {
      return "\u0026#" + c.charCodeAt(0) + ";";
    });
  }
  function toast(m) {
    var el = $("toast");
    if (!el) return;
    el.textContent = m;
    el.classList.add("on");
    setTimeout(function () { el.classList.remove("on"); }, 2800);
  }
  function readEnrollmentResponse(response) {
    var contentType = (response.headers.get("content-type") || "").toLowerCase();
    var isJson = contentType.indexOf("application/json") >= 0 || contentType.indexOf("+json") >= 0;
    if (!response.ok) {
      if (!isJson) {
        return response.text().then(function () {
          throw new Error("Enrollment request failed (HTTP " + response.status + ").");
        });
      }
      return response.json().then(function (data) {
        throw new Error((data && data.error) || "Enrollment request failed (HTTP " + response.status + ").");
      });
    }
    if (!isJson) {
      return response.text().then(function () {
        throw new Error("The enrollment service returned an unexpected response. Please try again later.");
      });
    }
    return response.json();
  }

  // ── External links ────────────────────────
  document.querySelectorAll("[data-l]").forEach(function (a) {
    if (DATA.CFG && DATA.CFG[a.dataset.l]) a.href = DATA.CFG[a.dataset.l];
  });

  // ── Persistent Application State (Per-Student Isolated) ──
  var S = {
    user: null,
    enrolled: [],
    scores: {},
    solved: {},
    roadmapProgress: {},
    interviews: [],
    testHistory: []
  };

  var aiBackendStatus = {
    checked: false,
    aiConfigured: false,
    speechConfigured: false,
    openaiConfigured: false,
    geminiConfigured: false,
    liveAvatarConfigured: false,
    liveAvatarSandbox: false,
    activeVoiceProvider: "browser-fallback",
    model: null
  };

  // authReady: true once the initial /api/auth/me check has completed.
  // The route guard only blocks AFTER we know whether the user is logged in.
  var authReady = false;

  function getUserStorageKey(user) {
    return user && user.id ? "cc_u_" + user.id : "cc_guest";
  }

  function loadLocalForUser(user) {
    S.enrolled = [];
    S.scores = {};
    S.solved = {};
    S.roadmapProgress = {};
    S.testHistory = [];

    try {
      var raw = localStorage.getItem(getUserStorageKey(user));
      if (raw) {
        var parsed = JSON.parse(raw);
        S.enrolled = Array.isArray(parsed.enrolled) ? parsed.enrolled : [];
        S.scores = parsed.scores || {};
        S.solved = parsed.solved || {};
        S.roadmapProgress = parsed.roadmapProgress || {};
        S.testHistory = Array.isArray(parsed.testHistory) ? parsed.testHistory : [];
      }
    } catch (e) { }
  }

  function resetStateToGuest() {
    S.user = null;
    document.body.classList.remove("auth-required");
    S.enrolled = [];
    S.scores = {};
    S.solved = {};
    S.roadmapProgress = {};
    S.interviews = [];
    S.testHistory = [];
    loadLocalForUser(null);
  }

  loadLocalForUser(null);

  function save() {
    try {
      var payload = {
        enrolled: S.enrolled || [],
        scores: S.scores || {},
        solved: S.solved || {},
        roadmapProgress: S.roadmapProgress || {},
        testHistory: S.testHistory || []
      };
      localStorage.setItem(getUserStorageKey(S.user), JSON.stringify(payload));
    } catch (e) { }

    if (S.user && S.user.id) {
      fetch("/api/student/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          solved: S.solved || {},
          testHistory: S.testHistory || [],
          roadmapProgress: S.roadmapProgress || {}
        })
      })
        .then(function (response) {
          return response.json().then(function (data) {
            if (!response.ok || !data || !data.success) {
              toast((data && data.error) || "Unable to save your progress to the server.");
            }
          }, function () {
            toast("The server returned an invalid response while saving your progress.");
          });
        })
        .catch(function () {
          toast("Unable to save your progress to the server. Check your connection and try again.");
        });
    }
  }

  function applyAuthSession(data) {
    if (data && data.user) {
      S.user = data.user;
      document.body.classList.remove("auth-required");
      loadLocalForUser(S.user);
      if (data.state) {
        if (Array.isArray(data.state.enrolled)) S.enrolled = data.state.enrolled;
        if (data.state.solved && typeof data.state.solved === "object" && !Array.isArray(data.state.solved)) S.solved = data.state.solved;
        if (Array.isArray(data.state.testHistory)) S.testHistory = data.state.testHistory;
        if (data.state.roadmapProgress && typeof data.state.roadmapProgress === "object") {
          S.roadmapProgress = data.state.roadmapProgress;
        }
      }
      S.interviews = Array.isArray(data.interviews) ? data.interviews : [];
    } else {
      resetStateToGuest();
    }
    navb();
  }

  function fetchAuthAndAiStatus() {
    var authSettled = false;
    function settleAuth(data) {
      applyAuthSession(data);
      authSettled = true;
      authReady = true;
      show(); // Single entry point: render correct tab now that auth is known
    }
    var pAuth = fetch("/api/auth/me")
      .then(function (r) { return r.json(); })
      .then(settleAuth)
      .catch(function () {
        settleAuth(null);
      });
    // Safety net: a stalled auth request must never leave the welcome dialog
    // stuck on an empty "checking" state. After 10s, render as a guest.
    var authTimeout = new Promise(function (resolve) {
      setTimeout(function () {
        if (!authSettled) settleAuth(null);
        resolve();
      }, 10000);
    });

    var pAi = fetch("/api/ai/status")
      .then(function (r) { return r.json(); })
      .then(function (d) {
        aiBackendStatus = {
          checked: true,
          aiConfigured: Boolean(d && d.aiConfigured),
          speechConfigured: Boolean(d && d.speechConfigured),
          openaiConfigured: Boolean(d && d.openaiConfigured),
          geminiConfigured: Boolean(d && d.geminiConfigured),
          liveAvatarConfigured: Boolean(d && d.liveAvatarConfigured),
          liveAvatarSandbox: Boolean(d && d.liveAvatarSandbox),
          activeVoiceProvider: (d && d.activeVoiceProvider) || "browser-fallback",
          model: (d && d.model) || null
        };
        if (cur === "mockinterview") renderInterviewStatusBanner();
      })
      .catch(function () {
        aiBackendStatus.checked = true;
      });

    return Promise.all([pAuth, pAi, authTimeout]);
  }

  function verifyAuthSession() {
    if (!authReady || !S.user) return;
    fetch("/api/auth/me")
      .then(function (response) {
        if (!response.ok) throw new Error("Session validation failed (HTTP " + response.status + ").");
        return response.json();
      })
      .then(function (data) {
        if (!data || !data.authenticated || !data.user) {
          resetStateToGuest();
          navb();
          history.replaceState(null, "", location.pathname + "#home");
          show();
        }
      })
      .catch(function (error) {
        console.error("Could not verify the student session:", error);
      });
  }

  setInterval(verifyAuthSession, 60000);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) verifyAuthSession();
  });

  // ── Header Navigation State ───────────────
  function navb() {
    var b = $("lg");
    if (!b) return;
    if (S.user) {
      b.textContent = "👤 " + S.user.name.split(" ")[0];
      b.onclick = function () { location.hash = "dashboard"; };
    } else {
      b.textContent = "Login";
      b.onclick = function () { showAuthGate({ force: true, mode: "login" }); };
    }
  }

  // ── Pill Filter Helper ────────────────────
  function pills(id, items, cb, activeItem) {
    var el = $(id);
    if (!el) return;
    el.innerHTML = "";
    items.forEach(function (k, i) {
      var b = document.createElement("button");
      b.textContent = k;
      if ((activeItem && k === activeItem) || (!activeItem && i === 0)) {
        b.classList.add("on");
      }
      b.onclick = function () {
        [].forEach.call(el.children, function (x) { x.classList.remove("on"); });
        b.classList.add("on");
        cb(k);
      };
      el.appendChild(b);
    });
    // Trigger initial callback
    var initActive = el.querySelector(".on") || el.firstChild;
    if (initActive) cb(initActive.textContent);
  }

  // ── Card Tilt Effect ──────────────────────
  function addTilt() {
    document.querySelectorAll(".card").forEach(function (c) {
      c.addEventListener("pointermove", function (e) {
        var b = c.getBoundingClientRect(),
          x = (e.clientX - b.left) / b.width - 0.5,
          y = (e.clientY - b.top) / b.height - 0.5;
        c.style.transform = "rotateY(" + x * 7 + "deg) rotateX(" + -y * 7 + "deg) translateY(-5px)";
      });
      c.addEventListener("pointerleave", function () { c.style.transform = ""; });
    });
  }

  // ── Scroll Animation Observer ─────────────
  var observer = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (entry.isIntersecting) entry.target.classList.add("visible");
    });
  }, { threshold: 0.1 });

  function observeAll() {
    document.querySelectorAll(".fade-up").forEach(function (el) { observer.observe(el); });
  }

  // ── Protected Routes (require login) ─────
  // Public catalog pages stay browsable; only account & interview areas need
  // a signed-in student. Backend APIs still enforce authentication.
  var PROTECTED_TABS = {
    "home": false,
    "courses": false,
    "course-detail": false,
    "roadmaps": false,
    "roadmap-detail": false,
    "notes": false,
    "recordings": false,
    "practice": false,
    "mocktests": false,
    "mockinterview": true,
    "dashboard": true
  };

  // ── Dedicated Authentication Page ────────
  function showAuthGate(options) {
    options = options || {};
    var overlay = $("auth-gate-overlay");
    var cardSlot = $("auth-gate-card-slot");
    if (!overlay || !cardSlot) return;

    var params = new URLSearchParams(location.search);
    var resetToken = params.get("reset");
    var googleError = params.get("auth") === "google" ? params.get("error") : "";
    var mode = options.mode || (resetToken ? "reset" : "login");

    document.body.classList.add("auth-required");
    var titleEl = $("auth-gate-title");
    var subEl = $("auth-gate-subtitle");
    if (titleEl) titleEl.textContent = resetToken ? "Choose a new password" : "Welcome to ASPIREXA";
    if (subEl) {
      subEl.textContent = resetToken
        ? "Set a new password to securely access your student account."
        : "Sign in to continue to your student account.";
    }
    overlay.style.display = "";
    overlay.classList.remove("hidden");
    overlay.setAttribute("aria-hidden", "false");
    // Never leave the welcome dialog empty: seed it with a loading state and
    // fall back to a recoverable message if the auth card cannot be drawn.
    cardSlot.innerHTML = '<p class="auth-checking" role="status">Checking your student session...</p>';
    try {
      renderAuthCard(cardSlot, {
        isPage: true,
        initialMode: mode,
        resetToken: resetToken,
        googleError: googleError,
        onSuccess: function () {
          overlay.classList.add("hidden");
          overlay.setAttribute("aria-hidden", "true");
          document.body.classList.remove("auth-required");
          try { history.replaceState(null, "", location.pathname + "#home"); } catch (e) {}
          show();
        }
      });
    } catch (err) {
      cardSlot.innerHTML = '<p class="auth-feedback error" role="alert">The sign-in form could not be loaded. ' +
        '<a href="" onclick="location.reload();return false;">Reload the page</a> to try again.</p>';
    }
  }

  // ── Single-Page Application Router ────────
  function show() {
    var rawHash = (location.hash || "#home").slice(1);
    var parts = rawHash.split("?");
    var route = parts[0];
    var queryStr = parts[1] || "";
    var query = {};
    if (queryStr) {
      queryStr.split("\u0026").forEach(function (param) {
        var kv = param.split("=");
        query[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || "");
      });
    }

    cur = tabs.indexOf(route) < 0 ? "home" : route;
    if (cur !== "interviews" && window.AspirexInterviewStudio && window.AspirexInterviewStudio.isSessionActive && window.AspirexInterviewStudio.isSessionActive()) {
      var targetTab = cur;
      cur = "interviews";
      try { history.replaceState(null, "", location.pathname + "#interviews"); } catch (e) {}
      window.AspirexInterviewStudio.terminateForNavigation("Session ended automatically: attempted to open another page (" + targetTab + ") during an active interview.");
    }
    window._currentTab = cur;

    if (new URLSearchParams(location.search).get("reset") && authReady) {
      showAuthGate();
      scrollTo(0, 0);
      return;
    }

    var navMap = {
      "course-detail": "courses",
      "roadmap-detail": "roadmaps"
    };
    var activeNav = navMap[cur] || cur;
    document.querySelectorAll("#nav a").forEach(function (a) {
      var href = a.getAttribute("href");
      a.classList.toggle("on", href === "#" + activeNav);
    });

    // Wait for initial auth check before rendering or gating protected tabs
    if (PROTECTED_TABS[cur] && !authReady) {
      return;
    }

    // ── Route Guard: only account & interview areas require a session ──
    var overlay = $("auth-gate-overlay");
    if (PROTECTED_TABS[cur] && !S.user && authReady) {
      showAuthGate({ mode: "login" });
      scrollTo(0, 0);
      return;
    }

    // Hide auth gate overlay on public pages / when authenticated
    if (overlay) {
      overlay.style.display = "";
      overlay.classList.add("hidden");
      overlay.setAttribute("aria-hidden", "true");
    }
    document.body.classList.remove("auth-required");

    // Handle the redirect back from Google sign-in.
    var gateParams = new URLSearchParams(location.search);
    if (gateParams.get("auth") === "google") {
      var gErr = gateParams.get("error");
      if (S.user) {
        toast("Signed in with Google. Welcome, " + S.user.name.split(" ")[0] + "!");
        try { history.replaceState(null, "", location.pathname + location.hash); } catch (e) {}
      } else if (gErr) {
        showAuthGate({ mode: "login" });
        try { history.replaceState(null, "", location.pathname + location.hash); } catch (e) {}
        return;
      }
    }

    // Toggle active section
    tabs.forEach(function (t) {
      var el = $("t-" + t);
      if (el) el.classList.toggle("on", t === cur);
    });

    scrollTo(0, 0);

    if (cur !== "mockinterview") {
      if (typeof cleanupConversationalInterview === "function") cleanupConversationalInterview();
      if (typeof stopSpeechAndMic === "function") stopSpeechAndMic();
      if (typeof stopInterviewMedia === "function") stopInterviewMedia();
      if (typeof interviewTimerInterval !== "undefined" && interviewTimerInterval) {
        clearInterval(interviewTimerInterval);
        interviewTimerInterval = null;
      }
    }

    // Route-specific dispatchers
    if (cur === "courses") {
      renderCourses();
    } else if (cur === "course-detail") {
      renderCourseDetail(query.id);
      if (query.enroll === "1") {
        var scannedCourse = DATA.COURSES_DETAILED.find(function (course) {
          return course.id === query.id;
        });
        if (scannedCourse) completeCourseEnrollment(scannedCourse);
      }
    } else if (cur === "roadmaps") {
      renderRoadmapsCatalog();
    } else if (cur === "roadmap-detail") {
      renderRoadmapDetail(query.id);
    } else if (cur === "notes") {
      initNotes();
    } else if (cur === "recordings") {
      initRecordings();
    } else if (cur === "practice") {
      initPractice();
    } else if (cur === "mocktests") {
      initMockTests();
    } else if (cur === "mockinterview") {
      initInterviews();
    } else if (cur === "dashboard") {
      dash();
    }

    setTimeout(observeAll, 60);
  }

  addEventListener("hashchange", show);
  addEventListener("pagehide", function () {
    if (typeof cleanupConversationalInterview === "function") cleanupConversationalInterview();
    if (typeof stopSpeechAndMic === "function") stopSpeechAndMic();
    if (typeof stopInterviewMedia === "function") stopInterviewMedia();
  });

  // ═══════════════════════════════════════════
  // 1. COURSES CATALOG & DETAIL VIEW
  // ═══════════════════════════════════════════
  var courseSearchQuery = "";
  var courseSelectedCategory = "All";
  var enrollmentQrModal = $("enrollment-qr-modal");
  var enrollmentQrPreviousFocus = null;

  function closeEnrollmentQr() {
    if (!enrollmentQrModal) return;
    enrollmentQrModal.classList.remove("is-open");
    enrollmentQrModal.setAttribute("aria-hidden", "true");
    document.body.classList.remove("enrollment-modal-open");
    if (enrollmentQrPreviousFocus && enrollmentQrPreviousFocus.isConnected) {
      enrollmentQrPreviousFocus.focus();
    }
  }

  if (enrollmentQrModal) {
    enrollmentQrModal.addEventListener("click", function (event) {
      if (event.target === enrollmentQrModal || event.target.id === "enrollment-qr-close") {
        closeEnrollmentQr();
      }
    });
    document.addEventListener("keydown", function (event) {
      if (!enrollmentQrModal.classList.contains("is-open")) return;
      if (event.key === "Escape") {
        closeEnrollmentQr();
      } else if (event.key === "Tab") {
        event.preventDefault();
        $("enrollment-qr-close").focus();
      }
    });
  }

  function openEnrollmentQr(course) {
    if (!S.user) {
      toast("Please sign in first to enroll in courses");
      location.hash = "course-detail?id=" + encodeURIComponent(course.id);
      return;
    }
    if (!enrollmentQrModal) {
      toast("The enrollment QR dialog is unavailable. Please refresh and try again.");
      return;
    }

    var title = $("enrollment-qr-course");
    var image = $("enrollment-qr-image");
    var frame = $("enrollment-qr-frame");
    var status = $("enrollment-qr-status");
    var closeButton = $("enrollment-qr-close");
    title.textContent = course.title;
    frame.hidden = false;
    image.hidden = false;
    status.textContent = "";
    status.classList.remove("error");
    image.onload = function () {
      status.textContent = "";
      status.classList.remove("error");
    };
    image.onerror = function () {
      image.hidden = true;
      frame.hidden = true;
      status.textContent = "The QR code image could not be displayed. Please close this dialog and try again.";
      status.classList.add("error");
    };
    enrollmentQrPreviousFocus = document.activeElement;
    enrollmentQrModal.classList.add("is-open");
    enrollmentQrModal.setAttribute("aria-hidden", "false");
    document.body.classList.add("enrollment-modal-open");
    closeButton.focus();
    if (image.complete) {
      if (image.naturalWidth) image.onload();
      else image.onerror();
    }
  }

  function completeCourseEnrollment(course) {
    if (!S.user || !course) return;
    fetch("/api/student/enroll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ courseId: course.id })
    })
      .then(readEnrollmentResponse)
      .then(function (data) {
        if (!data.success) {
          throw new Error(data.error || "Unable to complete enrollment.");
        }
        if (data.courseId !== course.id) {
          throw new Error("The enrollment response did not match the selected course.");
        }
        return data;
      })
      .then(function (data) {
        if (S.enrolled.indexOf(course.id) < 0) S.enrolled.push(course.id);
        save();
        if (data.alreadyEnrolled) {
          toast("You are already enrolled in " + course.title);
        } else {
          toast("Enrollment Successful! You are enrolled in " + course.title);
        }
        if (cur === "courses") renderFilteredCourseCards();
        if (cur === "course-detail") renderCourseDetail(course.id);
      })
      .catch(function (error) {
        toast(error.message || "Enrollment failed. Please try again.");
      });
  }

  function getCourseCategories() {
    var cats = ["All"];
    DATA.COURSES_DETAILED.forEach(function (c) {
      if (cats.indexOf(c.category) < 0) cats.push(c.category);
    });
    return cats;
  }

  function renderCourses() {
    var grid = $("cg");
    if (!grid) return;

    var filterInput = $("course-search-input");
    if (filterInput && !filterInput._initialized) {
      filterInput._initialized = true;
      filterInput.addEventListener("input", function (e) {
        courseSearchQuery = e.target.value.toLowerCase().trim();
        renderFilteredCourseCards();
      });
    }

    var pillsBox = $("course-category-pills");
    if (pillsBox && !pillsBox._initialized) {
      pillsBox._initialized = true;
      pills("course-category-pills", getCourseCategories(), function (cat) {
        courseSelectedCategory = cat;
        renderFilteredCourseCards();
      });
    } else {
      renderFilteredCourseCards();
    }
  }

  function renderFilteredCourseCards() {
    var grid = $("cg");
    if (!grid) return;
    grid.innerHTML = "";

    var filtered = DATA.COURSES_DETAILED.filter(function (c) {
      var matchesCategory = (courseSelectedCategory === "All" || c.category === courseSelectedCategory);
      var matchesSearch = true;
      if (courseSearchQuery) {
        var hay = (c.title + " " + c.shortDesc + " " + c.category + " " + (c.tech || []).join(" ")).toLowerCase();
        matchesSearch = hay.indexOf(courseSearchQuery) >= 0;
      }
      return matchesCategory && matchesSearch;
    });

    if (filtered.length === 0) {
      grid.innerHTML =
        '<div class="card" style="grid-column: 1 / -1; text-align:center; padding: 40px 20px;">' +
        '<h3>No matching courses found</h3>' +
        '<p style="color:var(--mut);margin-top:6px">Try a different search keyword or category filter.</p>' +
        '</div>';
      return;
    }

    filtered.forEach(function (c) {
      var d = document.createElement("div");
      d.className = "card course-card fade-up";
      var isEnrolled = S.enrolled.indexOf(c.title) >= 0 || S.enrolled.indexOf(c.id) >= 0;
      var techBadges = (c.tech || []).slice(0, 4).map(function (t) {
        return '<span class="tech-tag">' + E(t) + '</span>';
      }).join("");

      d.innerHTML =
        '<div class="course-visual-banner" style="background:' + (c.bannerBg || 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)') + ';">' +
        '<span class="course-banner-title">' + E(c.title) + '</span>' +
        '</div>' +
        '<div class="course-card-body" style="padding:18px 20px 8px">' +
        '<h3 style="margin:0;font-size:1.08rem;font-weight:700">' + E(c.title) + '</h3>' +
        '</div>' +
        '<div class="card-actions" style="padding:12px 20px 20px">' +
        '<a class="btn lb" href="#course-detail?id=' + encodeURIComponent(c.id) + '">View Details ↗</a>' +
        '<button class="btn' + (isEnrolled ? " g" : "") + '" id="enroll-' + c.id + '">' +
        (isEnrolled ? "Enrolled ✓" : "Enroll Now") +
        '</button>' +
        '</div>';

      d.querySelector('#enroll-' + c.id).onclick = function () { openEnrollmentQr(c); };
      grid.appendChild(d);
    });

    addTilt();
    observeAll();
  }

  // ── Render Dedicated Course Detail View ──
  function safeResourceUrl(value) {
    var url = String(value == null ? "" : value).trim();
    return /^(https?:\/\/|\/)/i.test(url) ? url : "";
  }

  function renderCourseDetail(courseId) {
    var container = $("course-detail-container");
    if (!container) return;

    var course = DATA.COURSES_DETAILED.find(function (c) {
      return c.id === courseId || c.title === courseId;
    });

    if (!course) {
      container.innerHTML =
        '<div class="breadcrumb-nav"><a href="#courses">← Back to Course Catalog</a></div>' +
        '<div class="card" style="text-align:center;padding:50px 20px">' +
        '<h3>Course Not Found</h3>' +
        '<p style="color:var(--mut);margin:10px 0 20px">The course you requested does not exist or may have been renamed.</p>' +
        '<a class="btn" href="#courses">Explore All Courses</a>' +
        '</div>';
      return;
    }

    var isEnrolled = S.enrolled.indexOf(course.title) >= 0 || S.enrolled.indexOf(course.id) >= 0;
    var resourceLink = safeResourceUrl(course.url);

    // Build outcomes HTML
    var outcomesHtml = (course.learnOutcomes || []).map(function (o) {
      return '<div class="outcome-item"><span class="outcome-icon">✓</span><span>' + E(o) + '</span></div>';
    }).join("");

    // Build prerequisites HTML
    var prereqHtml = (course.prerequisites || []).map(function (p) {
      return '<li>' + E(p) + '</li>';
    }).join("");

    // Build skills chips
    var skillsHtml = (course.skills || course.tech || []).map(function (s) {
      return '<span class="tech-tag" style="font-size:0.85rem;padding:5px 12px">' + E(s) + '</span>';
    }).join("");

    // Build curriculum accordion (supports both curriculum and modules schemas)
    var curriculumItems = (course.curriculum && course.curriculum.length)
      ? course.curriculum
      : (course.modules || []).map(function (m) {
        return {
          module: m.title + (m.duration ? " (" + m.duration + ")" : ""),
          lessons: [m.title]
        };
      });
    var curriculumHtml = curriculumItems.map(function (m, idx) {
      var lessonsHtml = (m.lessons || []).map(function (lesson, lIdx) {
        return '<div class="lesson-item"><span class="lesson-num">' + (idx + 1) + '.' + (lIdx + 1) + '</span><span>' + E(lesson) + '</span></div>';
      }).join("");

      return (
        '<details class="curriculum-module"' + (idx === 0 ? ' open' : '') + '>' +
        '<summary>' +
        '<span><b>' + E(m.module) + '</b></span>' +
        '</summary>' +
        '<div class="module-lessons">' + lessonsHtml + '</div>' +
        '</details>'
      );
    }).join("");

    // Build related courses
    var related = DATA.COURSES_DETAILED.filter(function (rc) {
      return rc.id !== course.id && rc.category === course.category;
    }).slice(0, 2);

    var relatedHtml = related.map(function (rc) {
      return (
        '<div class="card" style="padding:18px">' +
        '<div class="ic" style="font-size:1.6rem">' + (rc.icon || "📘") + '</div>' +
        '<h4 style="margin:8px 0 4px;font-size:1.05rem">' + E(rc.title) + '</h4>' +
        '<small style="color:var(--mut)">' + E(rc.duration) + ' · ' + E(rc.level) + '</small>' +
        '<div style="margin-top:12px">' +
        '<a class="btn lb" style="font-size:0.82rem;padding:6px 14px" href="#course-detail?id=' + encodeURIComponent(rc.id) + '">View Details ↗</a>' +
        '</div>' +
        '</div>'
      );
    }).join("");

    container.innerHTML =
      // Breadcrumb Navigation
      '<div class="breadcrumb-nav">' +
      '<a href="#home">Home</a>' +
      '<span class="breadcrumb-sep">/</span>' +
      '<a href="#courses">Courses</a>' +
      '<span class="breadcrumb-sep">/</span>' +
      '<span>' + E(course.title) + '</span>' +
      '</div>' +

      // Hero Banner Card
      '<div class="course-detail-hero" style="background-image:' + (course.bannerGradient || course.bannerBg || "none") + '">' +
      '<div class="badge-row">' +
      '<span class="chip">' + E(course.category) + '</span>' +
      '<span class="badge">' + E(course.badge || course.category || "Course") + '</span>' +
      '<span class="tech-tag" style="background:var(--card)">📶 ' + E(course.level) + '</span>' +
      '</div>' +
      '<h1>' + (course.icon ? course.icon + ' ' : '') + E(course.title) + '</h1>' +
      '<p class="desc-lead">' + E(course.fullDesc || course.shortDesc) + '</p>' +

      '<div class="hero-stats">' +
      '<div class="hero-stat-item"><small>Course Duration</small><b>' + E(course.duration) + '</b></div>' +
      '<div class="hero-stat-item"><small>Learning Format</small><b>Live Interactive Online</b></div>' +
      '<div class="hero-stat-item"><small>Skill Level</small><b>' + E(course.level) + '</b></div>' +
      '<div class="hero-stat-item"><small>Projects</small><b>Project Ideas &amp; Guidance</b></div>' +
      '</div>' +

      '<div class="row" style="margin-top:20px">' +
      '<button class="btn' + (isEnrolled ? " g" : "") + '" id="detail-enroll-btn" style="padding:14px 34px;font-size:1.05rem">' +
      (isEnrolled ? "Enrolled in Course ✓" : "Enroll in this Course 🚀") +
      '</button>' +
      '<a class="btn lb" href="https://chat.whatsapp.com/DncgRApLn1UIwHssRMZnFK" target="_blank" rel="noopener noreferrer">' +
      '💬 Join Course WhatsApp Group' +
      '</a>' +
      '</div>' +
      '</div>' +

      // Course resource / uploaded file supplied by admin
      (resourceLink ?
        '<div class="card" style="margin-top:24px;margin-bottom:24px">' +
        '<h3>Course Resource</h3>' +
        '<p style="color:var(--mut);margin:4px 0 14px">Open the file or enrollment link supplied for this course.</p>' +
        '<a class="btn lb" href="' + E(resourceLink) + '" target="_blank" rel="noopener noreferrer">Open course resource ↗</a>' +
        '</div>' : '') +

      // Split Content Layout
      '<div class="detail-split-grid">' +
      // Left Column (Core Curriculum & Outcomes)
      '<div>' +
      '<div class="card" style="margin-bottom:28px">' +
      '<h3>What You Will Learn 🎯</h3>' +
      '<p style="color:var(--mut);margin-top:4px">Concrete skills and competencies you will develop through hands-on practice.</p>' +
      '<div class="outcomes-grid">' + outcomesHtml + '</div>' +
      '</div>' +

      '<div class="card" style="margin-bottom:28px">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">' +
      '<div>' +
      '<h3>Comprehensive Curriculum 📑</h3>' +
      '<p style="color:var(--mut);margin-top:2px">Structured modules designed from basics to real-world production level.</p>' +
      '</div>' +
      '<small style="color:var(--b);font-weight:600">' + curriculumItems.length + ' In-depth Modules</small>' +
      '</div>' +
      '<div class="curriculum-accordion">' + curriculumHtml + '</div>' +
      '</div>' +
      '</div>' +

      // Right Column (Prerequisites, Tools, Related)
      '<div>' +
      '<div class="card" style="margin-bottom:24px">' +
      '<h3>Technologies &amp; Tools 🛠️</h3>' +
      '<div class="course-card" style="margin-top:14px"><div class="tech-tags">' + skillsHtml + '</div></div>' +
      '</div>' +

      '<div class="card" style="margin-bottom:24px">' +
      '<h3>Prerequisites &amp; Requirements 📋</h3>' +
      '<ul class="prereq-list">' + prereqHtml + '</ul>' +
      '</div>' +

      (related.length ?
        '<div class="card" style="margin-bottom:24px">' +
        '<h3>Related Courses</h3>' +
        '<div style="display:flex;flex-direction:column;gap:12px;margin-top:14px">' + relatedHtml + '</div>' +
        '</div>' : '') +

      '<div class="card comm">' +
      '<h4>Need Advice or Doubts?</h4>' +
      '<p style="font-size:0.9rem;margin:8px 0 14px">Speak directly with mentors and peers in our WhatsApp Community.</p>' +
      '<a class="btn" href="https://chat.whatsapp.com/DncgRApLn1UIwHssRMZnFK" target="_blank" rel="noopener noreferrer" style="font-size:0.88rem;padding:8px 16px">' +
      '💬 Join Community' +
      '</a>' +
      '</div>' +
      '</div>' +
      '</div>';

    var enrollBtn = $("detail-enroll-btn");
    if (enrollBtn) {
      enrollBtn.onclick = function () { openEnrollmentQr(course); };
    }

    addTilt();
    observeAll();
  }

  // ═══════════════════════════════════════════
  // 2. ROADMAPS CATALOG & CANDY CRUSH LEVEL SYSTEM
  // ═══════════════════════════════════════════
  function getRoadmapProgress(roadmapKey) {
    if (!S.roadmapProgress || typeof S.roadmapProgress !== "object") S.roadmapProgress = {};
    if (!S.roadmapProgress[roadmapKey]) {
      S.roadmapProgress[roadmapKey] = {
        unlockedLevel: 1,
        currentLevel: 1,
        completedLevels: [],
        levelScores: {},
        levelStars: {},
        completedTopics: {},
        completedProjects: {},
        recommendedNext: {}
      };
    }
    return S.roadmapProgress[roadmapKey];
  }

  function getLevelMeta(roadmapKey, idx) {
    var stage = (DATA.ROADMAPS[roadmapKey] && DATA.ROADMAPS[roadmapKey].stages[idx]) || {};
    var extra = (DATA.ROADMAP_LEVELS && DATA.ROADMAP_LEVELS[roadmapKey] && DATA.ROADMAP_LEVELS[roadmapKey][idx]) || {};
    return {
      level: idx + 1,
      title: stage.title || ("Level " + (idx + 1)),
      timeframe: stage.timeframe || "",
      desc: stage.desc || "",
      icon: extra.icon || "📘",
      difficulty: extra.difficulty || "Intermediate",
      estimatedTime: extra.estimatedTime || stage.timeframe || "30-40 Hours",
      skillsGained: extra.skillsGained || (DATA.ROADMAPS[roadmapKey] ? DATA.ROADMAPS[roadmapKey].skills.slice(0, 4) : []),
      expectedOutcome: extra.expectedOutcome || stage.desc || "",
      whatToLearn: extra.whatToLearn || stage.topics || [],
      learningOrder: extra.learningOrder || (stage.topics || []).map(function (t, i) { return (i + 1) + ". " + t; }),
      resourceLinks: extra.resourceLinks || [{ type: "Notes", title: stage.resources || "ASPIREX Study Resources", url: "#notes" }],
      practiceSuggestions: extra.practiceSuggestions || [{ type: "Coding", title: "Topic Practice Drills", desc: "Practice problems aligned with " + (stage.title || "this level") + "." }],
      miniProjects: extra.miniProjects || [{ title: (stage.title || "Stage") + " Mini Project", desc: "Build a practical project applying this level's core skills.", deliverables: "Working code + README" }],
      assessment: extra.assessment || []
    };
  }

  function renderRoadmapsCatalog() {
    var grid = $("roadmap-catalog-grid");
    if (!grid) return;
    grid.innerHTML = "";

    var pillsBox = $("rp");
    if (pillsBox && !pillsBox._initialized) {
      pillsBox._initialized = true;
      var keys = Object.keys(DATA.ROADMAPS);
      pills("rp", ["All Roadmaps"].concat(keys), function (selected) {
        renderFilteredRoadmaps(selected);
      });
    } else {
      renderFilteredRoadmaps("All Roadmaps");
    }
  }

  function renderFilteredRoadmaps(filterKey) {
    var grid = $("roadmap-catalog-grid");
    if (!grid) return;
    grid.innerHTML = "";

    var keys = Object.keys(DATA.ROADMAPS);
    if (filterKey !== "All Roadmaps") {
      keys = keys.filter(function (k) { return k === filterKey; });
    }

    keys.forEach(function (k) {
      var r = DATA.ROADMAPS[k];
      var rp = getRoadmapProgress(k);
      var totalLvls = (r.stages || []).length;
      var doneCount = (rp.completedLevels || []).length;
      var pct = totalLvls ? Math.round((doneCount / totalLvls) * 100) : 0;
      var totalStars = Object.keys(rp.levelStars || {}).reduce(function (sum, lk) {
        return sum + (Number(rp.levelStars[lk]) || 0);
      }, 0);

      var d = document.createElement("div");
      d.className = "card roadmap-card fade-up";

      var skillsBadges = (r.skills || []).slice(0, 5).map(function (s) {
        return '<span class="tech-tag">' + E(s) + '</span>';
      }).join("");

      var rmImg = (function (key) {
        var t = String(key || '').toLowerCase();
        if (t.indexOf('ai') >= 0 || t.indexOf('data') >= 0) {
          return 'https://images.unsplash.com/photo-1551288049-bebda4e38f71?auto=format&fit=crop&w=800&q=80';
        }
        if (t.indexOf('java') >= 0 || t.indexOf('backend') >= 0) {
          return 'https://images.unsplash.com/photo-1558494949-ef010cbdcc31?auto=format&fit=crop&w=800&q=80';
        }
        if (t.indexOf('python') >= 0) {
          return 'https://images.unsplash.com/photo-1526374965328-7f61d4dc18c5?auto=format&fit=crop&w=800&q=80';
        }
        return 'https://images.unsplash.com/photo-1504639725590-34d0984388bd?auto=format&fit=crop&w=800&q=80';
      })(k);

      d.innerHTML =
        '<div>' +
        '<img class="course-thumb" src="' + rmImg + '" alt="' + E(k) + '" loading="lazy">' +
        '<div style="display:flex;justify-content:space-between;align-items:center">' +
        '<span class="tech-tag" style="color:var(--b);border-color:var(--b)">Progress: ' + totalStars + ' / ' + (totalLvls * 3) + '</span>' +
        '</div>' +
        '<h3 style="margin-top:12px">' + E(k) + '</h3>' +
        '<div class="meta" style="margin:8px 0">' +
        '<span>⏱ ' + E(r.duration || "6-12 Months") + '</span>' +
        '<span>📶 ' + E(r.level || "Beginner to Pro") + '</span>' +
        '<span>🎮 ' + totalLvls + ' Levels</span>' +
        '</div>' +
        '<p style="color:var(--mut);font-size:0.92rem;line-height:1.55">' + E(r.desc) + '</p>' +
        '<div class="skill-chips">' + skillsBadges + '</div>' +
        '<div style="margin:10px 0 14px">' +
        '<div style="display:flex;justify-content:space-between;font-size:0.8rem;color:var(--mut);margin-bottom:4px">' +
        '<span>Level ' + Math.min(totalLvls, rp.unlockedLevel || 1) + ' of ' + totalLvls + ' Unlocked</span>' +
        '<b>' + pct + '%</b>' +
        '</div>' +
        '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
        '</div>' +
        '</div>' +
        '<div style="margin-top:8px">' +
        '<a class="btn" style="width:100%;text-align:center" href="#roadmap-detail?id=' + encodeURIComponent(k) + '">' +
        (doneCount > 0 ? "Continue Level Map 🗺️" : "Open Level Map 🗺️") +
        '</a>' +
        '</div>';

      grid.appendChild(d);
    });

    addTilt();
    observeAll();
  }

  function drawRoadmapMapPath() {
    var canvas = $("cc-map-canvas");
    var svg = $("cc-map-svg");
    if (!canvas || !svg) return;
    var nodes = canvas.querySelectorAll(".cc-level-node");
    if (nodes.length < 2) {
      svg.innerHTML = "";
      return;
    }

    var cRect = canvas.getBoundingClientRect();
    var w = Math.max(1, canvas.scrollWidth);
    var h = Math.max(1, canvas.scrollHeight);
    svg.setAttribute("viewBox", "0 0 " + w + " " + h);
    svg.setAttribute("width", w);
    svg.setAttribute("height", h);

    var pts = [];
    nodes.forEach(function (node) {
      var r = node.getBoundingClientRect();
      pts.push({
        x: (r.left - cRect.left) + r.width / 2,
        y: (r.top - cRect.top) + r.height / 2,
        completed: node.classList.contains("is-completed")
      });
    });

    var pathsHtml = "";
    for (var i = 0; i < pts.length - 1; i++) {
      var p1 = pts[i];
      var p2 = pts[i + 1];
      var midY = (p1.y + p2.y) / 2;
      var d = "M " + p1.x + " " + p1.y + " C " + p1.x + " " + midY + ", " + p2.x + " " + midY + ", " + p2.x + " " + p2.y;
      var stroke = p1.completed ? "#22c55e" : "rgba(124, 92, 255, 0.45)";
      var dash = p1.completed ? "" : ' stroke-dasharray="10 8"';
      pathsHtml += '<path d="' + d + '" fill="none" stroke="' + stroke + '" stroke-width="6" stroke-linecap="round"' + dash + ' />';
    }
    svg.innerHTML = pathsHtml;
  }

  // ── Render Candy Crush-Style Level Map for a Roadmap ──
  function renderRoadmapDetail(roadmapKey) {
    var container = $("roadmap-detail-container");
    if (!container) return;

    var roadmap = DATA.ROADMAPS[roadmapKey];
    if (!roadmap) {
      container.innerHTML =
        '<div class="breadcrumb-nav"><a href="#roadmaps">← Back to Roadmaps Catalog</a></div>' +
        '<div class="card" style="text-align:center;padding:50px 20px">' +
        '<h3>Roadmap Not Found</h3>' +
        '<p style="color:var(--mut);margin:10px 0 20px">The roadmap path you requested does not exist.</p>' +
        '<a class="btn" href="#roadmaps">Browse All Roadmaps</a>' +
        '</div>';
      return;
    }

    var stages = roadmap.stages || [];
    var rp = getRoadmapProgress(roadmapKey);
    var unlockedLevel = Math.min(stages.length || 1, rp.unlockedLevel || 1);
    var completedLevels = rp.completedLevels || [];
    var pct = stages.length ? Math.round((completedLevels.length / stages.length) * 100) : 0;
    var totalStars = Object.keys(rp.levelStars || {}).reduce(function (sum, lk) {
      return sum + (Number(rp.levelStars[lk]) || 0);
    }, 0);

    var zigzagPattern = ["pos-left", "pos-center-right", "pos-right", "pos-center-left"];

    var quickPillsHtml = stages.map(function (stage, idx) {
      var lvl = idx + 1;
      var meta = getLevelMeta(roadmapKey, idx);
      var isCompleted = completedLevels.indexOf(lvl) >= 0;
      var isUnlocked = lvl <= unlockedLevel;
      var cls = isCompleted ? "is-completed" : (isUnlocked ? "is-current" : "is-locked");
      var prefix = isCompleted ? "✓ " : (isUnlocked ? "▶ " : "🔒 ");
      return (
        '<button type="button" class="cc-level-pill ' + cls + '" data-jump-lvl="' + lvl + '" title="' + E(meta.title) + '">' +
        prefix + 'Lvl ' + lvl + ': ' + E(meta.title.split("&")[0].trim()) +
        '</button>'
      );
    }).join("");

    var levelsHtml = stages.map(function (stage, idx) {
      var lvl = idx + 1;
      var meta = getLevelMeta(roadmapKey, idx);
      var isCompleted = completedLevels.indexOf(lvl) >= 0;
      var isUnlocked = lvl <= unlockedLevel;
      var isCurrent = isUnlocked && !isCompleted && lvl === unlockedLevel;
      var stateClass = isCompleted ? "is-completed" : (isUnlocked ? "is-current" : "is-locked");
      var posClass = zigzagPattern[idx % zigzagPattern.length];
      var stars = Number((rp.levelStars && rp.levelStars[String(lvl)]) || 0);
      var bestScore = (rp.levelScores && rp.levelScores[String(lvl)]) ? rp.levelScores[String(lvl)] : 0;
      var doneTopics = (rp.completedTopics && Array.isArray(rp.completedTopics[String(lvl)])) ? rp.completedTopics[String(lvl)].length : 0;
      var totalTopics = (meta.whatToLearn || []).length;

      var badgeIcon = isCompleted ? "✓" : (isUnlocked ? "▶" : "🔒");
      var starsHtml = "";
      if (isCompleted) {
        for (var s = 1; s <= 3; s++) {
          starsHtml += s <= stars ? "★" : '<span class="star-empty">★</span>';
        }
      }

      var statusActionHtml = isCurrent
        ? '<div class="cc-node-cta">Start Learning ▶</div>'
        : (!isUnlocked
          ? '<div class="cc-node-lock-note">Pass Level ' + (lvl - 1) + ' (60%+) to unlock</div>'
          : (isCompleted
            ? '<div class="cc-node-done-note">Completed · Revisit</div>'
            : '<div class="cc-node-cta subtle">Open Level ▶</div>'));

      return (
        '<div class="cc-level-row ' + posClass + '">' +
        '<div class="cc-level-node-wrap">' +
        '<div class="cc-level-node ' + stateClass + '" data-lvl="' + lvl + '" role="button" tabindex="0" aria-label="Level ' + lvl + ': ' + E(meta.title) + '">' +
        '<span class="cc-node-badge">' + badgeIcon + '</span>' +
        '<span class="cc-node-icon">' + meta.icon + '</span>' +
        '<span class="cc-node-num">LVL ' + lvl + '</span>' +
        '</div>' +
        '<div class="cc-node-card ' + stateClass + '" data-lvl-card="' + lvl + '">' +
        (isCompleted ? '<div class="cc-node-stars">' + starsHtml + ' <small style="color:var(--ok);font-weight:700">(' + bestScore + '%)</small></div>' : '') +
        '<div class="cc-node-title">' + E(meta.title) + '</div>' +
        '<div class="cc-node-meta">' + E(meta.timeframe) + ' · ' + E(meta.difficulty) + ' · ' + doneTopics + '/' + totalTopics + ' topics</div>' +
        statusActionHtml +
        '</div>' +
        '</div>' +
        '</div>'
      );
    }).join("");

    container.innerHTML =
      '<div class="breadcrumb-nav">' +
      '<a href="#home">Home</a>' +
      '<span class="breadcrumb-sep">/</span>' +
      '<a href="#roadmaps">Roadmaps</a>' +
      '<span class="breadcrumb-sep">/</span>' +
      '<span>' + E(roadmapKey) + '</span>' +
      '</div>' +

      '<div class="card cc-roadmap-hero">' +
      '<div class="cc-roadmap-hero-main">' +
      '<div class="cc-roadmap-hero-top">' +
      '<span class="chip">' + (roadmap.icon || "🗺️") + ' ' + E(roadmap.role || roadmapKey) + '</span>' +
      '<div class="row">' +
      '<a class="btn lb" href="#roadmaps">← All Roadmaps</a>' +
      '<button type="button" class="btn" id="cc-hero-continue-btn">' + (completedLevels.length > 0 ? "Continue Level " + unlockedLevel + " ▶" : "Start Level 1 ▶") + '</button>' +
      '</div>' +
      '</div>' +
      '<h2>' + E(roadmapKey) + ' · Interactive Learning Roadmap</h2>' +
      '<p class="lead">' + E(roadmap.desc) + '</p>' +
      '<div class="cc-kpi-grid">' +
      '<div class="cc-kpi-pill"><small>Unlocked</small><b>Level ' + unlockedLevel + ' / ' + stages.length + '</b></div>' +
      '<div class="cc-kpi-pill"><small>Completed</small><b>' + completedLevels.length + ' / ' + stages.length + ' (' + pct + '%)</b></div>' +
      '<div class="cc-kpi-pill"><small>Stars Earned</small><b>★ ' + totalStars + ' / ' + (stages.length * 3) + '</b></div>' +
      '<div class="cc-kpi-pill"><small>Est. Duration</small><b>' + E(roadmap.duration || "10 Months") + '</b></div>' +
      '</div>' +
      '<div class="cc-hero-progress-wrap">' +
      '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
      '</div>' +
      '</div>' +
      '</div>' +

      '<div class="cc-level-pills" aria-label="Quick level navigation">' + quickPillsHtml + '</div>' +

      '<div class="cc-map-shell">' +
      '<div class="cc-map-legend">' +
      '<span class="cc-legend-item"><i class="cc-legend-dot completed"></i> Completed (Revisit anytime)</span>' +
      '<span class="cc-legend-item"><i class="cc-legend-dot current"></i> Unlocked / Current</span>' +
      '<span class="cc-legend-item"><i class="cc-legend-dot locked"></i> Locked (Pass previous assessment 60%+)</span>' +
      '</div>' +
      '<div class="cc-map-canvas" id="cc-map-canvas">' +
      '<svg class="cc-map-svg" id="cc-map-svg"></svg>' +
      levelsHtml +
      '</div>' +
      '</div>';

    function openLevelOrWarn(lvl) {
      if (lvl > unlockedLevel) {
        toast("🔒 Level " + lvl + " is locked! Pass Level " + (lvl - 1) + " assessment (60%+) to unlock.");
        return;
      }
      renderRoadmapLevelDetail(roadmapKey, lvl);
    }

    if ($("cc-hero-continue-btn")) {
      $("cc-hero-continue-btn").onclick = function () { openLevelOrWarn(unlockedLevel); };
    }

    container.querySelectorAll("[data-jump-lvl]").forEach(function (btn) {
      btn.onclick = function () {
        openLevelOrWarn(parseInt(btn.getAttribute("data-jump-lvl"), 10));
      };
    });

    // Bind node & card clicks
    container.querySelectorAll(".cc-level-node").forEach(function (node) {
      var lvl = parseInt(node.getAttribute("data-lvl"), 10);
      node.onclick = function () { openLevelOrWarn(lvl); };
      node.onkeydown = function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openLevelOrWarn(lvl);
        }
      };
    });
    container.querySelectorAll(".cc-node-card").forEach(function (card) {
      var lvl = parseInt(card.getAttribute("data-lvl-card"), 10);
      card.onclick = function () { openLevelOrWarn(lvl); };
    });

    requestAnimationFrame(drawRoadmapMapPath);
    if (!window._ccMapResizeBound) {
      window._ccMapResizeBound = true;
      window.addEventListener("resize", function () {
        if (cur === "roadmap-detail") drawRoadmapMapPath();
      });
    }

    observeAll();
  }

  // ── Render Selected Level Details + AI Assistant + Assessment ──
  function renderRoadmapLevelDetail(roadmapKey, levelNum) {
    var container = $("roadmap-detail-container");
    if (!container) return;
    var roadmap = DATA.ROADMAPS[roadmapKey];
    if (!roadmap || !roadmap.stages || !roadmap.stages[levelNum - 1]) return;

    var rp = getRoadmapProgress(roadmapKey);
    var unlockedLevel = rp.unlockedLevel || 1;
    if (levelNum > unlockedLevel) {
      toast("🔒 Complete Level " + (levelNum - 1) + " first to unlock Level " + levelNum + ".");
      renderRoadmapDetail(roadmapKey);
      return;
    }

    var totalLevels = roadmap.stages.length;
    var meta = getLevelMeta(roadmapKey, levelNum - 1);
    var lvlKey = String(levelNum);
    var doneTopics = (rp.completedTopics && Array.isArray(rp.completedTopics[lvlKey])) ? rp.completedTopics[lvlKey] : [];
    var doneProjects = (rp.completedProjects && Array.isArray(rp.completedProjects[lvlKey])) ? rp.completedProjects[lvlKey] : [];
    var isCompleted = (rp.completedLevels || []).indexOf(levelNum) >= 0;
    var bestScore = (rp.levelScores && rp.levelScores[lvlKey]) ? rp.levelScores[lvlKey] : 0;
    var bestStars = (rp.levelStars && rp.levelStars[lvlKey]) ? rp.levelStars[lvlKey] : 0;

    function computeReadinessPct(topicsDoneLen, projectsDoneLen, levelCompletedFlag) {
      var totalWeight = (meta.whatToLearn.length || 1) + 2;
      var doneFlag = typeof levelCompletedFlag === "boolean" ? levelCompletedFlag : isCompleted;
      var earned = topicsDoneLen + (projectsDoneLen > 0 ? 1 : 0) + (doneFlag ? 1 : 0);
      return Math.min(100, Math.round((earned / totalWeight) * 100));
    }

    function buildReqItemsHtml(topicsDoneLen, projectsDoneLen, levelCompletedFlag) {
      var doneFlag = typeof levelCompletedFlag === "boolean" ? levelCompletedFlag : isCompleted;
      return (
        '<li>' + (topicsDoneLen >= meta.whatToLearn.length ? "✅" : "⬜") + ' Study Level ' + levelNum + ' topics (' + topicsDoneLen + '/' + meta.whatToLearn.length + ')</li>' +
        '<li>' + (projectsDoneLen > 0 ? "✅" : "⬜") + ' Complete a mini project (' + projectsDoneLen + ' done)</li>' +
        '<li>' + (doneFlag ? "✅" : "⬜") + ' Pass Level ' + levelNum + ' Assessment (&ge; 60%)</li>'
      );
    }

    var topicsHtml = meta.whatToLearn.map(function (t, i) {
      var checked = doneTopics.indexOf(t) >= 0;
      return (
        '<label class="cc-topic-check-item' + (checked ? " is-done" : "") + '">' +
        '<input type="checkbox" class="cc-topic-cb" data-topic-idx="' + i + '"' + (checked ? " checked" : "") + '>' +
        '<span>' + E(t) + '</span>' +
        '</label>'
      );
    }).join("");

    var orderHtml = meta.learningOrder.map(function (step, idx) {
      var cleanStep = String(step).replace(/^\d+\.\s*/, "");
      return (
        '<div class="cc-step-item">' +
        '<span class="cc-step-num">' + (idx + 1) + '</span>' +
        '<span>' + E(cleanStep) + '</span>' +
        '</div>'
      );
    }).join("");

    var resourcesHtml = meta.resourceLinks.map(function (res) {
      var isExternal = res.url && res.url.indexOf("http") === 0;
      return (
        '<a href="' + E(res.url || "#notes") + '"' + (isExternal ? ' target="_blank" rel="noopener noreferrer"' : '') + ' class="cc-resource-link">' +
        '<span class="cc-resource-left"><span class="tech-tag">' + E(res.type) + '</span><span>' + E(res.title) + '</span></span>' +
        '<span class="cc-resource-arrow">↗</span>' +
        '</a>'
      );
    }).join("");

    var practiceHtml = meta.practiceSuggestions.map(function (p) {
      return (
        '<div class="cc-practice-card">' +
        '<div class="cc-practice-head">' +
        '<span class="tech-tag">' + E(p.type) + '</span>' +
        '<b>' + E(p.title) + '</b>' +
        '</div>' +
        '<p>' + E(p.desc) + '</p>' +
        '</div>'
      );
    }).join("");

    var projectsHtml = meta.miniProjects.map(function (proj, i) {
      var pDone = doneProjects.indexOf(proj.title) >= 0;
      return (
        '<div class="cc-project-card' + (pDone ? " is-done" : "") + '" data-proj-card="' + i + '">' +
        '<div class="cc-project-body">' +
        '<b>🛠️ ' + E(proj.title) + '</b>' +
        '<p>' + E(proj.desc) + '</p>' +
        '<small>Deliverable: ' + E(proj.deliverables || "GitHub repo") + '</small>' +
        '</div>' +
        '<button type="button" class="btn ' + (pDone ? "g" : "lb") + ' cc-proj-btn" data-proj-idx="' + i + '">' + (pDone ? "Completed ✓" : "Mark Complete") + '</button>' +
        '</div>'
      );
    }).join("");

    var skillsHtml = meta.skillsGained.map(function (s) {
      return '<span class="tech-tag">' + E(s) + '</span>';
    }).join("");

    var starStr = "";
    for (var s = 1; s <= 3; s++) starStr += s <= bestStars ? "★" : "☆";
    var initialReadiness = computeReadinessPct(doneTopics.length, doneProjects.length);
    var initialTopicPct = meta.whatToLearn.length ? Math.round((doneTopics.length / meta.whatToLearn.length) * 100) : 0;

    container.innerHTML =
      '<div class="breadcrumb-nav">' +
      '<a href="#roadmaps">Roadmaps</a>' +
      '<span class="breadcrumb-sep">/</span>' +
      '<a href="#roadmap-detail?id=' + encodeURIComponent(roadmapKey) + '" id="cc-back-to-map-link">' + E(roadmapKey) + ' Level Map</a>' +
      '<span class="breadcrumb-sep">/</span>' +
      '<span>Level ' + levelNum + '</span>' +
      '</div>' +

      '<div class="card cc-level-hero">' +
      '<div class="cc-level-hero-top">' +
      '<div class="cc-level-badges">' +
      '<span class="chip">' + meta.icon + ' ' + E(roadmapKey) + ' · Level ' + levelNum + ' of ' + totalLevels + '</span>' +
      '<span class="tech-tag">📶 ' + E(meta.difficulty) + '</span>' +
      '<span class="tech-tag">⏱ ' + E(meta.estimatedTime) + '</span>' +
      (isCompleted
        ? '<span class="tech-tag" style="color:var(--ok);border-color:var(--ok)">Completed ✓ · ' + starStr + ' (' + bestScore + '%)</span>'
        : '<span class="tech-tag" style="color:var(--b);border-color:var(--b)">In Progress</span>') +
      '</div>' +
      '<div class="row">' +
      '<button type="button" class="btn lb" id="cc-btn-back-map">← Back to Level Map</button>' +
      (levelNum < unlockedLevel ? '<button type="button" class="btn" id="cc-btn-next-lvl">Next Level (' + (levelNum + 1) + ') →</button>' : '') +
      '</div>' +
      '</div>' +
      '<h2>' + E(meta.title) + '</h2>' +
      '<p class="lead">' + E(meta.desc) + '</p>' +
      '<div class="cc-level-readiness">' +
      '<div class="cc-readiness-head"><span>Level Readiness</span><b id="cc-readiness-text">' + initialReadiness + '%</b></div>' +
      '<div class="bar"><i id="cc-readiness-bar" style="width:' + initialReadiness + '%"></i></div>' +
      '</div>' +
      '</div>' +

      '<div class="cc-level-detail-grid">' +
      '<div class="cc-level-main">' +
      '<div class="card cc-section-card">' +
      '<div class="cc-section-head">' +
      '<h3>A. What to Learn</h3>' +
      '<small id="cc-topic-counter" class="cc-counter-pill">' + doneTopics.length + ' / ' + meta.whatToLearn.length + ' Completed</small>' +
      '</div>' +
      '<div class="bar cc-mini-bar"><i id="cc-topic-bar" style="width:' + initialTopicPct + '%"></i></div>' +
      '<div class="cc-topic-list">' + topicsHtml + '</div>' +
      '</div>' +

      '<div class="card cc-section-card">' +
      '<h3 class="cc-section-title">B. Recommended Learning Order</h3>' +
      '<div class="cc-steps-list">' + orderHtml + '</div>' +
      '</div>' +

      '<div class="card cc-section-card">' +
      '<h3 class="cc-section-title">C. Recommended Resources</h3>' +
      '<div class="cc-resources-list">' + resourcesHtml + '</div>' +
      '</div>' +

      '<div class="card cc-section-card">' +
      '<h3 class="cc-section-title">D. Practice Suggestions</h3>' +
      '<div class="cc-practice-grid">' + practiceHtml + '</div>' +
      '</div>' +

      '<div class="card cc-section-card">' +
      '<h3 class="cc-section-title">E. Hands-On Mini Projects</h3>' +
      '<div class="cc-projects-list">' + projectsHtml + '</div>' +
      '</div>' +
      '</div>' +

      '<aside class="cc-level-sidebar">' +
      '<div class="card cc-section-card">' +
      '<h3 class="cc-section-title">F. Level Completion Requirements</h3>' +
      '<ul class="prereq-list" id="cc-req-list">' + buildReqItemsHtml(doneTopics.length, doneProjects.length) + '</ul>' +
      '<div class="cc-skills-block">' +
      '<small class="cc-skills-label">Skills You Will Gain</small>' +
      '<div class="tech-tags">' + skillsHtml + '</div>' +
      '</div>' +
      '</div>' +

      '<div class="card cc-section-card cc-ai-assistant-box">' +
      '<div class="cc-section-head">' +
      '<h3 style="margin:0">🤖 AI Learning Assistant</h3>' +
      '<span class="tech-tag" style="color:var(--b);border-color:var(--b)">Lvl ' + levelNum + ' Context</span>' +
      '</div>' +
      '<p class="cc-muted-sub">Tailored guidance for <b>' + E(meta.title) + '</b> based on your completed topics.</p>' +
      '<div class="cc-ai-quick-btns">' +
      '<button type="button" class="cc-ai-quick-btn" data-ai-act="what_first">What to learn first?</button>' +
      '<button type="button" class="cc-ai-quick-btn" data-ai-act="what_next">What to study next?</button>' +
      '<button type="button" class="cc-ai-quick-btn" data-ai-act="resources">Best resources</button>' +
      '<button type="button" class="cc-ai-quick-btn" data-ai-act="practice">Practice ideas</button>' +
      '<button type="button" class="cc-ai-quick-btn" data-ai-act="mini_project">Mini project help</button>' +
      '</div>' +
      '<div class="cc-ai-input-row">' +
      '<input type="text" id="cc-ai-question-input" placeholder="Ask about any topic in Level ' + levelNum + '...">' +
      '<button type="button" class="btn" id="cc-ai-ask-btn">Ask AI</button>' +
      '</div>' +
      '<div id="cc-ai-output"></div>' +
      '</div>' +

      '<div class="card cc-section-card">' +
      '<h3>🎯 Level ' + levelNum + ' Assessment</h3>' +
      '<p class="cc-muted-sub">Score <b>60% or higher</b> (3/5) to earn 1–3 stars and unlock Level ' + Math.min(totalLevels, levelNum + 1) + '.</p>' +
      '<div id="cc-assessment-box">' +
      '<button type="button" class="btn" id="cc-start-quiz-btn" style="width:100%">' + (isCompleted ? "Retake Level Assessment 🔄" : "Start Level Assessment 🚀") + '</button>' +
      '</div>' +
      '</div>' +

      '<div class="card cc-section-card">' +
      '<h3 class="cc-section-title">G. Learning Information</h3>' +
      '<div class="cc-info-rows">' +
      '<div><b>Estimated Time:</b> ' + E(meta.estimatedTime) + '</div>' +
      '<div><b>Difficulty:</b> ' + E(meta.difficulty) + '</div>' +
      '<div><b>Expected Outcome:</b> ' + E(meta.expectedOutcome) + '</div>' +
      '</div>' +
      '</div>' +
      '</aside>' +
      '</div>';

    scrollTo(0, 0);

    function refreshLiveProgressUI(progressObj) {
      var tDone = (progressObj.completedTopics && Array.isArray(progressObj.completedTopics[lvlKey])) ? progressObj.completedTopics[lvlKey].length : 0;
      var pDone = (progressObj.completedProjects && Array.isArray(progressObj.completedProjects[lvlKey])) ? progressObj.completedProjects[lvlKey].length : 0;
      var lvlDone = Array.isArray(progressObj.completedLevels) && progressObj.completedLevels.indexOf(levelNum) >= 0;
      var tPct = meta.whatToLearn.length ? Math.round((tDone / meta.whatToLearn.length) * 100) : 0;
      var rPct = computeReadinessPct(tDone, pDone, lvlDone);

      if ($("cc-topic-counter")) $("cc-topic-counter").textContent = tDone + " / " + meta.whatToLearn.length + " Completed";
      if ($("cc-topic-bar")) $("cc-topic-bar").style.width = tPct + "%";
      if ($("cc-readiness-bar")) $("cc-readiness-bar").style.width = rPct + "%";
      if ($("cc-readiness-text")) $("cc-readiness-text").textContent = rPct + "%";
      if ($("cc-req-list")) $("cc-req-list").innerHTML = buildReqItemsHtml(tDone, pDone, lvlDone);
    }

    // Back & Next buttons
    $("cc-btn-back-map").onclick = function () { renderRoadmapDetail(roadmapKey); };
    $("cc-back-to-map-link").onclick = function (e) { e.preventDefault(); renderRoadmapDetail(roadmapKey); };
    if ($("cc-btn-next-lvl")) {
      $("cc-btn-next-lvl").onclick = function () { renderRoadmapLevelDetail(roadmapKey, levelNum + 1); };
    }

    // Topic checkboxes
    container.querySelectorAll(".cc-topic-cb").forEach(function (cb) {
      cb.onchange = function () {
        var idx = parseInt(cb.getAttribute("data-topic-idx"), 10);
        var topic = meta.whatToLearn[idx];
        var label = cb.closest(".cc-topic-check-item");
        if (label) label.classList.toggle("is-done", cb.checked);

        fetch("/api/roadmaps/progress", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "toggle_topic",
            roadmapKey: roadmapKey,
            level: levelNum,
            totalLevels: totalLevels,
            topic: topic,
            allTopics: meta.whatToLearn
          })
        })
          .then(function (r) { return r.json(); })
          .then(function (res) {
            if (res && res.success && res.progress) {
              S.roadmapProgress[roadmapKey] = res.progress;
              save();
              refreshLiveProgressUI(res.progress);
            }
          })
          .catch(function () { });
      };
    });

    // Mini project toggles (in-place update, preserving scroll & AI chat)
    container.querySelectorAll(".cc-proj-btn").forEach(function (btn) {
      btn.onclick = function () {
        var idx = parseInt(btn.getAttribute("data-proj-idx"), 10);
        var proj = meta.miniProjects[idx];
        if (!proj) return;
        btn.disabled = true;
        fetch("/api/roadmaps/progress", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "toggle_project",
            roadmapKey: roadmapKey,
            level: levelNum,
            totalLevels: totalLevels,
            projectTitle: proj.title
          })
        })
          .then(function (r) { return r.json(); })
          .then(function (res) {
            if (res && res.success && res.progress) {
              S.roadmapProgress[roadmapKey] = res.progress;
              save();
              var pList = (res.progress.completedProjects && res.progress.completedProjects[lvlKey]) || [];
              var isNowDone = pList.indexOf(proj.title) >= 0;
              btn.className = "btn " + (isNowDone ? "g" : "lb") + " cc-proj-btn";
              btn.textContent = isNowDone ? "Completed ✓" : "Mark Complete";
              var card = container.querySelector('[data-proj-card="' + idx + '"]');
              if (card) card.classList.toggle("is-done", isNowDone);
              refreshLiveProgressUI(res.progress);
              toast(isNowDone ? "Mini project marked complete!" : "Mini project marked incomplete.");
            }
          })
          .catch(function () { toast("Failed to save project status."); })
          .finally(function () { btn.disabled = false; });
      };
    });

    // AI Learning Assistant
    function askRoadmapAI(actionType, customQuestion) {
      var out = $("cc-ai-output");
      if (!out) return;
      out.innerHTML = '<div class="cc-ai-response">⏳ Thinking in context of <b>' + E(roadmapKey) + ' · Level ' + levelNum + '</b>...</div>';
      var latestRp = getRoadmapProgress(roadmapKey);
      var latestTopics = (latestRp.completedTopics && latestRp.completedTopics[lvlKey]) || [];

      fetch("/api/ai/roadmap-assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roadmapKey: roadmapKey,
          level: levelNum,
          levelTitle: meta.title,
          topics: meta.whatToLearn,
          completedTopics: latestTopics,
          resources: meta.resourceLinks,
          miniProjects: meta.miniProjects,
          actionType: actionType,
          question: customQuestion || ""
        })
      })
        .then(function (r) { return r.json(); })
        .then(function (res) {
          if (!res || !res.success) {
            out.innerHTML = '<div class="cc-ai-response" style="color:var(--bad)">' + E((res && res.error) || "AI Assistant unavailable.") + '</div>';
            return;
          }
          var stepsHtml = (res.nextSteps || []).map(function (st) {
            return '<li style="margin:4px 0">' + E(st) + '</li>';
          }).join("");
          out.innerHTML =
            '<div class="cc-ai-response">' +
            '<b style="color:var(--b)">' + E(res.title) + '</b>' +
            '<p style="margin:8px 0">' + E(res.reply) + '</p>' +
            (stepsHtml ? '<ul style="padding-left:18px;margin:6px 0 0">' + stepsHtml + '</ul>' : '') +
            '</div>';
        })
        .catch(function () {
          out.innerHTML = '<div class="cc-ai-response" style="color:var(--bad)">Network error reaching AI Learning Assistant.</div>';
        });
    }

    container.querySelectorAll(".cc-ai-quick-btn").forEach(function (btn) {
      btn.onclick = function () {
        askRoadmapAI(btn.getAttribute("data-ai-act"), "");
      };
    });

    var askBtn = $("cc-ai-ask-btn");
    var qInput = $("cc-ai-question-input");
    if (askBtn && qInput) {
      askBtn.onclick = function () {
        var q = qInput.value.trim();
        if (!q) { toast("Type a question about Level " + levelNum + " first."); return; }
        askRoadmapAI("ask", q);
      };
      qInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); askBtn.click(); }
      });
    }

    // Level Assessment Runner
    var startQuizBtn = $("cc-start-quiz-btn");
    if (startQuizBtn) {
      startQuizBtn.onclick = function () {
        startLevelAssessment(roadmapKey, levelNum, totalLevels, meta, refreshLiveProgressUI);
      };
    }
  }

  function startLevelAssessment(roadmapKey, levelNum, totalLevels, meta, onUpdate) {
    var box = $("cc-assessment-box");
    if (!box) return;
    var questions = meta.assessment || [];
    if (!questions.length) {
      toast("No assessment questions configured for this level.");
      return;
    }
    var answers = {};

    var letters = ["A", "B", "C", "D", "E", "F"];

    function renderQuiz() {
      var answeredCount = Object.keys(answers).length;
      var headerHtml =
        '<div class="cc-quiz-progress">' +
        '<span>Answered ' + answeredCount + ' / ' + questions.length + '</span>' +
        '<span>Pass: 60%+</span>' +
        '</div>';

      var html = questions.map(function (item, qIdx) {
        var optsHtml = item.options.map(function (opt, oIdx) {
          var sel = answers[qIdx] === oIdx ? " selected" : "";
          var letter = letters[oIdx] || String(oIdx + 1);
          return '<button type="button" class="cc-quiz-option' + sel + '" data-q="' + qIdx + '" data-o="' + oIdx + '"><span class="cc-quiz-letter">' + letter + '</span><span>' + E(opt) + '</span></button>';
        }).join("");
        return (
          '<div class="cc-quiz-q-block">' +
          '<p class="cc-quiz-q-title">' + (qIdx + 1) + '. ' + E(item.q) + '</p>' +
          optsHtml +
          '</div>'
        );
      }).join("");

      box.innerHTML =
        headerHtml +
        html +
        '<button type="button" class="btn" id="cc-submit-quiz-btn" style="width:100%">Submit Level ' + levelNum + ' Assessment ✓</button>';

      box.querySelectorAll(".cc-quiz-option").forEach(function (btn) {
        btn.onclick = function () {
          var qi = parseInt(btn.getAttribute("data-q"), 10);
          var oi = parseInt(btn.getAttribute("data-o"), 10);
          answers[qi] = oi;
          renderQuiz();
        };
      });

      $("cc-submit-quiz-btn").onclick = function () {
        if (Object.keys(answers).length < questions.length) {
          toast("Please answer all " + questions.length + " questions before submitting.");
          return;
        }
        var score = 0;
        questions.forEach(function (item, idx) {
          if (answers[idx] === item.answer) score++;
        });

        fetch("/api/roadmaps/progress", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "submit_assessment",
            roadmapKey: roadmapKey,
            level: levelNum,
            totalLevels: totalLevels,
            score: score,
            total: questions.length,
            passingScore: 60
          })
        })
          .then(function (r) { return r.json(); })
          .then(function (res) {
            if (!res || !res.success) {
              toast((res && res.error) || "Could not save assessment.");
              return;
            }
            S.roadmapProgress[roadmapKey] = res.progress;
            save();
            if (typeof onUpdate === "function") onUpdate(res.progress);

            var starsText = "";
            for (var s = 1; s <= 3; s++) starsText += s <= res.stars ? "★" : "☆";

            var reviewHtml = questions.map(function (item, idx) {
              var ok = answers[idx] === item.answer;
              return (
                '<div style="font-size:0.82rem;padding:8px;border-radius:8px;background:color-mix(in srgb,var(--bg) 55%,transparent);margin-bottom:6px;border-left:3px solid ' + (ok ? "var(--ok)" : "var(--bad)") + '">' +
                '<b>Q' + (idx + 1) + ':</b> ' + (ok ? "✅ Correct" : "❌ Incorrect") + ' — ' + E(item.explanation || "") +
                '</div>'
              );
            }).join("");

            box.innerHTML =
              '<div style="text-align:center;padding:12px 0">' +
              '<div style="font-size:1.8rem;color:#facc15;letter-spacing:4px">' + starsText + '</div>' +
              '<h4 style="margin:6px 0">' + (res.passed ? "🎉 Level " + levelNum + " Passed!" : "Keep Practicing — Try Again") + '</h4>' +
              '<p style="color:var(--mut);font-size:0.9rem;margin-bottom:12px">Score: <b>' + res.score + ' / ' + res.total + ' (' + res.percentage + '%)</b></p>' +
              (res.unlockedNext ? '<p style="color:var(--ok);font-weight:700;margin-bottom:12px">🔓 Level ' + res.nextLevel + ' is now unlocked!</p>' : '') +
              '</div>' +
              reviewHtml +
              '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">' +
              '<button type="button" class="btn lb" id="cc-retry-quiz-btn" style="flex:1">Retry 🔄</button>' +
              (res.unlockedNext ? '<button type="button" class="btn" id="cc-go-next-btn" style="flex:1">Go to Level ' + res.nextLevel + ' →</button>' : '') +
              '<button type="button" class="btn g" id="cc-go-map-btn" style="flex:1">Level Map 🗺️</button>' +
              '</div>';

            $("cc-retry-quiz-btn").onclick = function () { startLevelAssessment(roadmapKey, levelNum, totalLevels, meta, onUpdate); };
            $("cc-go-map-btn").onclick = function () { renderRoadmapDetail(roadmapKey); };
            if ($("cc-go-next-btn")) {
              $("cc-go-next-btn").onclick = function () { renderRoadmapLevelDetail(roadmapKey, res.nextLevel); };
            }
          })
          .catch(function () { toast("Network error submitting assessment."); });
      };
    }

    renderQuiz();
  }

  // ═══════════════════════════════════════════
  // 3. HANDWRITTEN NOTES (Genuine Notes Only)
  // ═══════════════════════════════════════════
  var notesSearchQuery = "";
  var notesSelectedSubject = "All";

  function getNoteSubjects() {
    var subjects = ["All"];
    DATA.NOTES.forEach(function (n) {
      if (n.subject && subjects.indexOf(n.subject) < 0) subjects.push(n.subject);
    });
    return subjects;
  }

  function initNotes() {
    var filterInput = $("note-search-input");
    if (filterInput && !filterInput._initialized) {
      filterInput._initialized = true;
      filterInput.addEventListener("input", function (e) {
        notesSearchQuery = e.target.value.toLowerCase().trim();
        renderFilteredNotes();
      });
    }

    var pillsBox = $("np");
    if (pillsBox && !pillsBox._initialized) {
      pillsBox._initialized = true;
      pills("np", getNoteSubjects(), function (subj) {
        notesSelectedSubject = subj;
        renderFilteredNotes();
      });
    } else {
      renderFilteredNotes();
    }
  }

  function renderFilteredNotes() {
    var grid = $("ng");
    if (!grid) return;
    grid.innerHTML = "";

    var filtered = DATA.NOTES.filter(function (n) {
      var matchesSubj = (notesSelectedSubject === "All" || n.subject === notesSelectedSubject);
      var matchesSearch = true;
      if (notesSearchQuery) {
        var hay = (n.title + " " + n.desc + " " + n.subject).toLowerCase();
        matchesSearch = hay.indexOf(notesSearchQuery) >= 0;
      }
      return matchesSubj && matchesSearch;
    });

    if (filtered.length === 0) {
      grid.innerHTML =
        '<div class="card" style="grid-column: 1 / -1; text-align:center; padding: 40px 20px">' +
        '<div style="font-size:2.2rem;margin-bottom:10px">📝</div>' +
        '<h3>No matching notes found</h3>' +
        '<p style="color:var(--mut);margin-top:6px">Try a different search term or select another subject category.</p>' +
        '</div>';
      return;
    }

    filtered.forEach(function (n) {
      var d = document.createElement("div");
      d.className = "card note-card-enhanced fade-up";

      var subj = String(n.subject || "").toLowerCase();
      var iconBg = "linear-gradient(135deg, #4f46e5, #06b6d4)";
      var iconSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>';
      if (subj.indexOf("dsa") >= 0) {
        iconBg = "linear-gradient(135deg, #2563eb, #38bdf8)";
        iconSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M12 7.5V12m0 0-4.5 4M12 12l4.5 4"/></svg>';
      } else if (subj.indexOf("computer") >= 0 || subj.indexOf("system") >= 0 || subj.indexOf("network") >= 0) {
        iconBg = "linear-gradient(135deg, #059669, #34d399)";
        iconSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/></svg>';
      } else if (subj.indexOf("programming") >= 0 || subj.indexOf("java") >= 0) {
        iconBg = "linear-gradient(135deg, #ea580c, #fb923c)";
        iconSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>';
      } else if (subj.indexOf("database") >= 0 || subj.indexOf("dbms") >= 0) {
        iconBg = "linear-gradient(135deg, #7c3aed, #c084fc)";
        iconSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>';
      }

      d.innerHTML =
        '<div class="note-rect-banner" style="background:' + iconBg + ';color:#fff;padding:18px 14px;border-radius:14px 14px 0 0;display:flex;align-items:center;justify-content:center;gap:10px">' +
        iconSvg +
        '<span style="font-weight:700;font-size:0.9rem">' + E(n.subject) + '</span>' +
        '</div>' +
        '<div style="padding:14px 16px 6px">' +
        '<h3 style="margin:0;font-size:1.02rem;line-height:1.35">' + E(n.title) + '</h3>' +
        '</div>' +
        '<div style="padding:10px 16px 16px">' +
        ((n.url || n.fileUrl) && (n.url || n.fileUrl) !== '#'
          ? '<a class="btn" style="width:100%;text-align:center;padding:9px 14px;display:block;font-size:0.88rem" href="' + E(n.url || n.fileUrl) + '" download target="_blank">Download Handwritten PDF</a>'
          : '<button class="btn g" style="width:100%;text-align:center;padding:9px 14px;opacity:0.75;font-size:0.88rem" disabled title="File not yet uploaded">PDF Unavailable</button>') +
        '</div>';

      if (!n.url || n.url === '#') {
        d.querySelector('button').onclick = function () {
          toast("This PDF resource is not yet available for download.");
        };
      }

      grid.appendChild(d);
    });

    addTilt();
    observeAll();
  }

  // ═══════════════════════════════════════════
  // 4. CLASS RECORDINGS (YouTube Archive)
  // ═══════════════════════════════════════════
  var recordingsSubject = "All";

  function initRecordings() {
    var subjects = ["All"];
    DATA.RECORDINGS.forEach(function (v) {
      if (v.subject && subjects.indexOf(v.subject) < 0) subjects.push(v.subject);
    });

    var pillsBox = $("recording-pills");
    if (pillsBox && !pillsBox._initialized) {
      pillsBox._initialized = true;
      pills("recording-pills", subjects, function (sub) {
        recordingsSubject = sub;
        renderFilteredRecordings();
      });
    } else {
      renderFilteredRecordings();
    }
  }

  function renderFilteredRecordings() {
    var grid = $("vg");
    if (!grid) return;
    grid.innerHTML = "";

    var filtered = DATA.RECORDINGS.filter(function (v) {
      return (recordingsSubject === "All" || v.subject === recordingsSubject);
    });

    filtered.forEach(function (v) {
      var a = document.createElement("a");
      a.className = "card vid fade-up";
      a.style.display = "block";
      a.href = v.link || DATA.CFG.yt;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.innerHTML =
        '<div class="thumb" style="background:linear-gradient(135deg,rgba(124,92,255,0.7),rgba(255,79,154,0.7))">' +
        '🎬<b>▶</b>' +
        '<span style="position:absolute;bottom:8px;right:10px;background:rgba(0,0,0,0.75);color:#fff;padding:2px 8px;border-radius:4px;font-size:0.75rem;font-family:JetBrains Mono">' + E(v.duration) + '</span>' +
        '</div>' +
        '<div class="bd">' +
        '<span class="tech-tag" style="margin-bottom:6px;display:inline-block">' + E(v.course) + '</span>' +
        '<h3>' + E(v.title) + '</h3>' +
        '<small>' + new Date(v.date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) + '</small>' +
        '<p style="color:var(--mut);font-size:.9rem;margin-top:6px">' + E(v.desc) + '</p>' +
        '<span class="lv">Watch on YouTube ↗</span>' +
        '</div>';
      grid.appendChild(a);
    });

    addTilt();
    observeAll();
  }

  // ═══════════════════════════════════════════
  // 5. PRACTICE PROBLEM TRACKER
  // ═══════════════════════════════════════════
  var PK = Object.keys(DATA.PRACTICE)[0];

  function prac(k) {
    PK = k;
    var allList = DATA.PRACTICE[k] || [];
    var searchInput = $("practice-search-input");
    var q = searchInput ? searchInput.value.trim().toLowerCase() : "";
    var L = allList;
    if (q) {
      L = allList.filter(function (x) {
        return (x[0] && x[0].toLowerCase().indexOf(q) >= 0) || (x[4] && x[4].toLowerCase().indexOf(q) >= 0);
      });
    }
    var totalAll = allList.length;
    var dn = allList.filter(function (x) { return S.solved[x[1]]; }).length;
    var pp = $("pp");
    if (pp) {
      pp.innerHTML =
        "<b>" + dn + " / " + totalAll + ' solved</b><div class="bar"><i style="width:' + (totalAll ? (dn / totalAll * 100) : 0) + '%"></i></div>';
    }
    var box = $("pl");
    if (box) {
      box.innerHTML = "";
      if (!L.length) {
        box.innerHTML = '<p style="color:var(--mut);padding:24px;text-align:center">No problems matching search criteria.</p>';
      } else {
        L.forEach(function (x) {
          var d = document.createElement("div");
          d.className = "pr";
          d.innerHTML =
            '<input type="checkbox"' + (S.solved[x[1]] ? " checked" : "") + ">" +
            '<a target="_blank" rel="noopener noreferrer" href="https://leetcode.com/problems/' + x[1] + '/">' + E(x[0]) + " ↗</a>" +
            '<span class="df ' + x[2] + '">' + x[2] + "</span>" +
            (x[4] ? '<span class="tech-tag" style="margin-left:auto">' + E(x[4]) + '</span>' : '');
          d.firstChild.onchange = function () {
            if (this.checked) S.solved[x[1]] = 1;
            else delete S.solved[x[1]];
            save();
            prac(PK);
          };
          box.appendChild(d);
        });
      }
    }
  }

  function initPractice() {
    var searchInput = $("practice-search-input");
    if (searchInput && !searchInput._bound) {
      searchInput._bound = true;
      searchInput.oninput = function () {
        prac(PK);
      };
    }
    pills("pk", Object.keys(DATA.PRACTICE), function (k) {
      PK = k;
      prac(k);
    }, PK);
    prac(PK);
  }

  // ═══════════════════════════════════════════
  // 6. MOCK TESTS & ONLINE ASSESSMENTS
  // ═══════════════════════════════════════════
  var mi = 0, ms = 0, mk = "", mqs = [];

  function mock(k) {
    mk = k;
    var testData = (DATA.MOCK_TESTS && DATA.MOCK_TESTS[k]) ? DATA.MOCK_TESTS[k] : ((DATA.MOCKTESTS && DATA.MOCKTESTS[k]) ? DATA.MOCKTESTS[k] : null);
    if (testData && testData.questions) {
      mqs = testData.questions;
    } else if (Array.isArray(testData)) {
      mqs = testData;
    } else {
      mqs = [];
    }
    mi = 0;
    ms = 0;
    mq();
  }

  function mq() {
    var b = $("mb");
    if (!b) return;
    if (mi >= mqs.length) {
      var rec = {
        title: mk,
        score: ms,
        total: mqs.length,
        percentage: Math.round((ms / Math.max(1, mqs.length)) * 100),
        date: new Date().toISOString().slice(0, 10)
      };
      S.scores[mk] = { s: ms, n: mqs.length, d: rec.date };
      if (!S.testHistory) S.testHistory = [];
      S.testHistory.unshift(rec);
      save();

      b.innerHTML =
        '<div class="card" style="text-align:center;padding:32px 20px">' +
        '<span class="chip">Assessment Complete</span>' +
        '<h3 style="margin:14px 0 6px">' + E(mk) + ' Results</h3>' +
        '<p class="stat">' + ms + ' / ' + mqs.length + '</p>' +
        '<p style="color:var(--mut);margin-bottom:18px">' +
        (ms === mqs.length ? 'Perfect Score! Exceptional placement readiness 🎉' : (ms >= mqs.length * 0.7 ? 'Great job! Strong conceptual understanding 👏' : 'Keep practicing, review fundamentals 💪')) +
        '</p>' +
        '<div style="display:flex;gap:12px;justify-content:center;flex-wrap:wrap">' +
        '<button class="btn" id="btn-retake-mock">Retake Test 🔄</button>' +
        '<a class="btn g" href="#dashboard">View in Dashboard 👤</a>' +
        '</div>' +
        '</div>';

      var retakeBtn = $("btn-retake-mock");
      if (retakeBtn) {
        retakeBtn.onclick = function () { mock(mk); };
      }

      if (window._robotWave && ms >= Math.ceil(mqs.length * 0.7)) {
        window._robotWave();
      }
      return;
    }

    var qItem = mqs[mi];
    var qText = qItem.q || qItem[0] || "";
    var qOpts = qItem.options || qItem[1] || [];
    var qAns = (typeof qItem.answer !== "undefined") ? qItem.answer : qItem[2];
    var qExp = qItem.explanation || "";

    b.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">' +
      '<small style="color:var(--mut)">Question ' + (mi + 1) + ' of ' + mqs.length + '</small>' +
      '<span class="chip" style="font-size:0.75rem">' + E(mk) + '</span>' +
      '</div>' +
      '<h3 style="margin:8px 0 16px;line-height:1.4">' + E(qText) + '</h3>' +
      '<div class="opts"></div>' +
      '<div id="mock-explanation" style="display:none;margin-top:16px;padding:12px 14px;border-radius:10px;background:color-mix(in srgb,var(--bg) 60%,transparent);border:1px solid var(--bd);font-size:0.9rem"></div>';

    var o = b.querySelector(".opts");
    var expBox = $("mock-explanation");
    var dn = false;

    qOpts.forEach(function (x, i) {
      var bt = document.createElement("button");
      bt.textContent = x;
      bt.onclick = function () {
        if (dn) return;
        dn = true;
        if (i === qAns) {
          ms++;
          bt.className = "r";
        } else {
          bt.className = "w";
          if (o.children[qAns]) o.children[qAns].className = "r";
        }
        if (qExp && expBox) {
          expBox.style.display = "block";
          expBox.innerHTML = "<b>Explanation:</b> " + E(qExp);
        }
        setTimeout(function () {
          mi++;
          mq();
        }, qExp ? 1400 : 900);
      };
      o.appendChild(bt);
    });
  }

  function initMockTests() {
    var source = DATA.MOCK_TESTS || DATA.MOCKTESTS || {};
    var testKeys = Object.keys(source);
    if (!testKeys.length) return;
    pills("mp", testKeys, function (k) {
      mock(k);
    });
    mock(testKeys[0]);
  }


  // ═══════════════════════════════════════════
  // 7. COMPLETE AI MOCK INTERVIEW MODULE
  // ═══════════════════════════════════════════
  var activeTrackKey = Object.keys(DATA.INTERVIEWS || {})[0] || "Technical Interview";
  var activeTrackConfig = {
    interviewType: "Technical",
    role: "",
    company: "",
    technology: "JavaScript",
    topic: "",
    language: "JavaScript",
    gdFocus: "",
    experience: "Student / Fresher (0-1 Years)",
    difficulty: "Medium",
    numQuestions: 4,
    durationMinutes: 15,
    mode: "Live Voice Conversation",
    autoPauseOnTabSwitch: true,
    requestFullscreen: false
  };
  var interviewerSettings = {
    interviewerGender: "female",
    interviewerAvatarId: "female-professional-v1",
    interviewerVoiceId: "Kore",
    liveAvatarVoiceId: "",
    spokenLanguage: "en",
    interviewerPersonality: "professional",
    speakingSpeed: 1
  };
  var liveSession = null;
  var liveVoiceEngine = null;
  var liveAvatarCtrl = null;
  var previewAvatarCtrls = {};
  var liveTimerInterval = null;
  var liveSecondsRemaining = 0;
  var liveTotalSeconds = 0;
  var liveIntegrityHandler = null;
  var liveFullscreenHandler = null;
  var liveBeforeUnloadHandler = null;
  var isSubmittingTurn = false;
  var interviewQuestions = [];
  var currentQIndex = 0;
  var sessionAnswers = [];
  var recognition = null;
  var isRecording = false;
  var interviewMediaStream = null;
  var interviewMediaRequestId = 0;
  var interviewMediaActive = false;
  var speechAudioContext = null;
  var speechAudioSource = null;
  var speechAnalyser = null;
  var speechAnimationFrame = null;
  var speechRequestController = null;
  var speechGenerationId = 0;
  var isInterviewerSpeaking = false;
  var voiceReadEnabled = true;
  var interviewTimerInterval = null;
  var interviewSecondsRemaining = 0;
  var interviewTotalSeconds = 0;
  var pendingFollowUp = null;
  var activeIntroGreeting = "";
  var sessionResumePayload = null;
  var sessionExtractedMeta = null;

  var SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SpeechRec) {
    try {
      recognition = new SpeechRec();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = "en-US";
    } catch (e) {
      recognition = null;
    }
  }

  function formatTime(totalSec) {
    var sec = Math.max(0, Math.floor(Number(totalSec) || 0));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return (m < 10 ? "0" + m : "" + m) + ":" + (s < 10 ? "0" + s : "" + s);
  }

  function getInterviewerStage(voiceSettings) {
    var gender = voiceSettings && voiceSettings.interviewerGender === "male" ? "male" : "female";
    return document.querySelector('.interviewer-choice-card[data-gender="' + gender + '"] .anime-avatar-stage') ||
      document.querySelector("#anime-interviewer-mount .anime-avatar-stage");
  }

  function setInterviewerState(state, voiceSettings) {
    isInterviewerSpeaking = state === "speaking" || state === "thinking";
    var stage = getInterviewerStage(voiceSettings);
    if (stage) {
      stage.classList.remove("is-speaking", "is-listening", "is-thinking");
      if (state) stage.classList.add("is-" + state);
    }
    var badge = stage && stage.closest(".anime-interviewer-card")
      ? stage.closest(".anime-interviewer-card").querySelector(".anime-badge")
      : null;
    if (badge) {
      badge.textContent = state === "speaking"
        ? "🗣️ " + (voiceSettings && voiceSettings.interviewerGender === "male" ? "Alex Morgan" : "Jordan Lee") + " is speaking"
        : state === "thinking"
          ? "💭 Considering your response..."
          : state === "listening"
            ? "🎙️ Listening / Ready for your answer"
            : "🤖 " + (voiceSettings && voiceSettings.interviewerGender === "male" ? "Alex Morgan" : "Jordan Lee") + " · Ready";
    }
    var micButton = $("btn-mic");
    var submitButton = $("btn-submit-ans");
    if (micButton) micButton.disabled = isInterviewerSpeaking;
    if (submitButton && isInterviewerSpeaking) submitButton.disabled = true;
    else if (submitButton && state !== "thinking") submitButton.disabled = false;
  }

  function interviewerDisplayName() {
    return interviewerSettings.interviewerGender === "male" ? "Alex Morgan" : "Jordan Lee";
  }

  function stopSpeechPlayback() {
    speechGenerationId++;
    if (speechRequestController) {
      speechRequestController.abort();
      speechRequestController = null;
    }
    if (speechAnimationFrame) {
      cancelAnimationFrame(speechAnimationFrame);
      speechAnimationFrame = null;
    }
    if ("speechSynthesis" in window) {
      try { window.speechSynthesis.cancel(); } catch (e) { }
    }
    if (speechAudioSource) {
      speechAudioSource.onended = null;
      try { speechAudioSource.stop(); } catch (e) { }
      try { speechAudioSource.disconnect(); } catch (e) { }
      speechAudioSource = null;
    }
    if (speechAnalyser) {
      try { speechAnalyser.disconnect(); } catch (e) { }
      speechAnalyser = null;
    }
    var activeStage = document.querySelector("#interview-stage .anime-avatar-stage");
    var mouth = activeStage && activeStage.querySelector(".anime-mouth");
    if (mouth) {
      mouth.setAttribute("ry", "2");
      mouth.removeAttribute("style");
    }
    isInterviewerSpeaking = false;
  }

  function stopInterviewMedia() {
    interviewMediaRequestId++;
    interviewMediaActive = false;
    var stream = interviewMediaStream;
    interviewMediaStream = null;
    if (stream) {
      stream.getTracks().forEach(function (track) {
        track.onended = null;
        track.stop();
      });
    }
    document.querySelectorAll("#candidate-camera-preview").forEach(function (video) {
      video.pause();
      video.srcObject = null;
    });
    document.querySelectorAll(".interview-camera-frame").forEach(function (frame) {
      frame.classList.remove("is-active");
    });
    var cameraStatus = $("interview-camera-status");
    var microphoneStatus = $("interview-microphone-status");
    if (cameraStatus) cameraStatus.textContent = "Camera off";
    if (microphoneStatus) microphoneStatus.textContent = "Microphone off";
  }

  function interviewMediaPanel() {
    return '<aside class="interview-media-panel" aria-label="Interview camera and microphone status">' +
      '<div class="interview-camera-frame"><video id="candidate-camera-preview" autoplay muted playsinline></video>' +
      '<span class="camera-placeholder">Camera preview starts after you begin</span>' +
      '<span class="camera-live-indicator"><i></i> LIVE PREVIEW</span></div>' +
      '<div class="interview-device-status"><b>Candidate devices</b>' +
      '<span id="interview-camera-status">Camera waiting for permission</span>' +
      '<span id="interview-microphone-status">Microphone waiting for permission</span>' +
      '<small>Your camera and microphone are active only during this interview. All tracks stop when you leave or finish.</small></div>' +
      '</aside>';
  }

  function attachInterviewCamera() {
    if (!interviewMediaStream) return;
    var video = $("candidate-camera-preview");
    var frame = video && video.closest(".interview-camera-frame");
    if (video) {
      if (frame) frame.classList.add("is-active");
      video.srcObject = interviewMediaStream;
      var playResult = video.play();
      if (playResult && typeof playResult.catch === "function") {
        playResult.catch(function (error) {
          if (!error || error.name !== "AbortError") {
            console.warn("Candidate camera preview could not start:", error);
          }
        });
      }
    }
    var cameraStatus = $("interview-camera-status");
    var microphoneStatus = $("interview-microphone-status");
    var videoTrack = interviewMediaStream.getVideoTracks().find(function (track) { return track.readyState === "live"; });
    var audioTrack = interviewMediaStream.getAudioTracks().find(function (track) { return track.readyState === "live"; });
    if (cameraStatus) cameraStatus.textContent = videoTrack ? "Camera on · Live preview" : "Camera unavailable";
    if (microphoneStatus) microphoneStatus.textContent = audioTrack
      ? (isRecording ? "Microphone on · Transcribing your answer" : "Microphone on · Ready")
      : "Microphone unavailable";
  }

  function endInterviewAfterMediaFailure() {
    if (!interviewMediaActive) return;
    if (interviewTimerInterval) {
      clearInterval(interviewTimerInterval);
      interviewTimerInterval = null;
    }
    stopSpeechAndMic();
    stopInterviewMedia();
    cleanupConversationalInterview();
    toast("Camera or microphone disconnected. The interview has ended and all media tracks were stopped.");
    renderInterviewDashboard("All Interviews");
  }

  function startInterviewMedia() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error("Camera and microphone access requires a supported browser on HTTPS or localhost."));
    }
    var requestId = ++interviewMediaRequestId;
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }
    }).then(function (stream) {
      if (requestId !== interviewMediaRequestId || cur !== "mockinterview") {
        stream.getTracks().forEach(function (track) { track.stop(); });
        return null;
      }
      interviewMediaStream = stream;
      interviewMediaActive = true;
      stream.getTracks().forEach(function (track) {
        track.onended = function () {
          if (interviewMediaStream === stream && interviewMediaActive) endInterviewAfterMediaFailure();
        };
      });
      attachInterviewCamera();
      return stream;
    });
  }

  function stopSpeechAndMic() {
    stopSpeechPlayback();
    var avatar = document.querySelector(".interviewer-avatar.speaking");
    if (avatar) avatar.classList.remove("speaking");
    setInterviewerState("");
    if (isRecording && recognition) {
      try { recognition.stop(); } catch (e) { }
    }
    if (window.AspirexInterviewUI && window.AspirexInterviewUI.stopListening) {
      window.AspirexInterviewUI.stopListening();
    }
    isRecording = false;
  }

  function ensureSpeechAudioContext() {
    var AudioContextType = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextType) return Promise.reject(new Error("Web Audio is not available in this browser."));
    if (!speechAudioContext || speechAudioContext.state === "closed") {
      speechAudioContext = new AudioContextType();
    }
    return speechAudioContext.resume().then(function () { return speechAudioContext; });
  }

  function playGeneratedSpeech(audioBase64, settings, generationId, onEnd) {
    return ensureSpeechAudioContext().then(function (audioContext) {
      var binary = window.atob(audioBase64);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return audioContext.decodeAudioData(bytes.buffer).then(function (buffer) {
        if (generationId !== speechGenerationId) return;
        var source = audioContext.createBufferSource();
        var analyser = audioContext.createAnalyser();
        analyser.fftSize = 512;
        source.buffer = buffer;
        source.connect(analyser);
        analyser.connect(audioContext.destination);
        speechAudioSource = source;
        speechAnalyser = analyser;

        var samples = new Float32Array(analyser.fftSize);
        function animateMouth() {
          if (generationId !== speechGenerationId || !speechAnalyser) return;
          speechAnalyser.getFloatTimeDomainData(samples);
          var energy = 0;
          for (var i = 0; i < samples.length; i++) energy += samples[i] * samples[i];
          var amplitude = Math.sqrt(energy / samples.length);
          var currentStage = getInterviewerStage(settings);
          var currentMouth = currentStage && currentStage.querySelector(".anime-mouth");
          if (currentMouth) currentMouth.setAttribute("ry", (2 + Math.min(7, amplitude * 90)).toFixed(1));
          speechAnimationFrame = requestAnimationFrame(animateMouth);
        }

        source.onended = function () {
          if (generationId !== speechGenerationId) return;
          try { source.disconnect(); } catch (e) { }
          try { analyser.disconnect(); } catch (e) { }
          speechAudioSource = null;
          speechAnalyser = null;
          if (speechAnimationFrame) cancelAnimationFrame(speechAnimationFrame);
          speechAnimationFrame = null;
          if (onEnd) onEnd();
        };
        setInterviewerState("speaking", settings);
        animateMouth();
        source.start(0);
      });
    });
  }

  function readAloud(text, voiceSettings, force, onComplete) {
    if (!text || (!force && !voiceReadEnabled)) {
      if (onComplete) onComplete();
      return;
    }
    stopSpeechPlayback();
    var settings = voiceSettings || interviewerSettings;
    var generationId = speechGenerationId;
    setInterviewerState("thinking", settings);
    var finishSpeech = function () {
      if (generationId !== speechGenerationId) return;
      setInterviewerState("listening", settings);
      var activeStage = getInterviewerStage(settings);
      var mouth = activeStage && activeStage.querySelector(".anime-mouth");
      if (mouth) mouth.setAttribute("ry", "2");
      if (onComplete) onComplete();
    };
    var useBrowserVoice = function () {
      if (generationId !== speechGenerationId) return;
      if (window.AspirexInterviewUI && window.AspirexInterviewUI.speak) {
        window.AspirexInterviewUI.speak(String(text), settings, function () {
          setInterviewerState("speaking", settings);
        }, function () {}, finishSpeech);
        return;
      }
      finishSpeech();
      toast("Voice playback is not supported in this browser.");
    };

    if (!aiBackendStatus.speechConfigured) {
      useBrowserVoice();
      return;
    }

    speechRequestController = new AbortController();
    ensureSpeechAudioContext().catch(function () {});
    fetch("/api/ai/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: speechRequestController.signal,
      body: JSON.stringify({
        text: String(text),
        voice: settings.interviewerVoiceId,
        personality: settings.interviewerPersonality,
        speed: settings.speakingSpeed
      })
    })
      .then(function (response) {
        return response.json().then(function (body) {
          if (!response.ok || !body || !body.success || !body.audio) {
            throw new Error((body && body.error) || "AI speech generation failed.");
          }
          return body;
        });
      })
      .then(function (body) {
        if (generationId !== speechGenerationId) return;
        speechRequestController = null;
        return playGeneratedSpeech(body.audio, settings, generationId, finishSpeech);
      })
      .catch(function (error) {
        if (generationId !== speechGenerationId || (error && error.name === "AbortError")) return;
        speechRequestController = null;
        console.warn("AI interviewer voice unavailable; using browser speech synthesis.", error);
        useBrowserVoice();
      });
  }

  function validateAnswerClient(answerText, codeText, isCoding, questionText) {
    var text = String(answerText || "").trim();
    var code = String(codeText || "").trim();
    if (!text && !code) {
      return { valid: false, reason: "Please write or dictate your answer before submitting." };
    }
    var combined = isCoding ? (text + " " + code).trim() : text;
    if (combined.length < 20) {
      return { valid: false, reason: "Your response is too brief (minimum 20 characters). Please explain your reasoning." };
    }
    if (/(.)\1{5,}/i.test(text) || /(.)\1{7,}/i.test(combined)) {
      return { valid: false, reason: "Repeated character sequences are not valid interview responses." };
    }
    var normalized = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
    var blocked = ["idk", "i dont know", "dont know", "nothing", "none", "na", "n a", "skip", "pass", "test", "testing", "hello", "hi", "asdf", "qwerty", "xyz", "abc", "no idea", "not sure", "blah", "lorem ipsum"];
    if (!isCoding && blocked.indexOf(normalized) >= 0) {
      return { valid: false, reason: "Placeholder phrases cannot be evaluated. Explain your thinking or click 'Skip Question'." };
    }
    var words = normalized.split(" ").filter(Boolean);
    var meaningful = words.filter(function (w) { return w.length >= 2 && /[a-z]/.test(w); });
    if (!isCoding && meaningful.length < 5) {
      return { valid: false, reason: "Please write or speak at least 5 meaningful words so the AI can evaluate your response." };
    }
    if (isCoding && code.length < 25 && meaningful.length < 5) {
      return { valid: false, reason: "Please provide code in the editor or explain your algorithmic approach in at least 5 words." };
    }
    if (text.length >= 20 && words.length >= 4) {
      var withVowels = words.filter(function (w) { return /[aeiouy]/i.test(w); }).length;
      if (withVowels / words.length < 0.45) {
        return { valid: false, reason: "Your response looks unreadable or gibberish. Please write a clear explanation." };
      }
    }
    var qNorm = String(questionText || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
    if (qNorm.length > 25 && normalized === qNorm) {
      return { valid: false, reason: "You repeated the question prompt verbatim. Please answer in your own words." };
    }
    return { valid: true };
  }

  function recommendCampusResources(trackKey, evaluatedItems) {
    var courses = [];
    var roadmaps = [];
    var notes = [];
    var practices = [];

    function addCourseByTitle(titleOrId) {
      if (!titleOrId) return;
      var found = (DATA.COURSES_DETAILED || []).find(function (c) {
        return c.id === titleOrId || c.title.toLowerCase() === String(titleOrId).toLowerCase();
      });
      if (found && !courses.some(function (x) { return x.id === found.id; })) courses.push(found);
    }

    function addRoadmapByKey(key) {
      if (key && DATA.ROADMAPS && DATA.ROADMAPS[key] && roadmaps.indexOf(key) < 0) {
        roadmaps.push(key);
      }
    }

    function addNoteByTitle(title) {
      if (!title) return;
      var found = (DATA.NOTES || []).find(function (n) {
        return n.title.toLowerCase() === String(title).toLowerCase();
      });
      if (found && !notes.some(function (x) { return x.title === found.title; })) notes.push(found);
    }

    function addPracticeByKey(key) {
      if (key && DATA.PRACTICE && DATA.PRACTICE[key] && practices.indexOf(key) < 0) {
        practices.push(key);
      }
    }

    // Track defaults
    var track = DATA.INTERVIEWS[trackKey] || {};
    addCourseByTitle(track.recCourse);
    addRoadmapByKey(track.recRoadmap);
    addNoteByTitle(track.recNote);
    addPracticeByKey(track.recPractice);

    // Question-specific matches
    (evaluatedItems || []).forEach(function (item) {
      addCourseByTitle(item.recCourse);
      addRoadmapByKey(item.recRoadmap);
      addNoteByTitle(item.recNote);
      addPracticeByKey(item.recPractice);
    });

    // Score-based intelligent matching
    var avgTech = evaluatedItems.length ? evaluatedItems.reduce(function (a, b) { return a + (b.technicalScore || 0); }, 0) / evaluatedItems.length : 10;
    var avgComm = evaluatedItems.length ? evaluatedItems.reduce(function (a, b) { return a + (b.communicationScore || 0); }, 0) / evaluatedItems.length : 10;
    var avgProb = evaluatedItems.length ? evaluatedItems.reduce(function (a, b) { return a + (b.problemSolvingScore || 0); }, 0) / evaluatedItems.length : 10;

    if (avgComm < 7.5) addCourseByTitle("HR & Behavioral Questions Mastery");
    if (avgProb < 7.5) {
      addCourseByTitle("Data Structures & Algorithms");
      addPracticeByKey("Data Structures and Algorithms");
    }
    if (avgTech < 7.5) addCourseByTitle("CS Fundamentals: OS, DBMS & CN");

    if (!courses.length && DATA.COURSES_DETAILED.length) courses.push(DATA.COURSES_DETAILED[0]);
    if (!roadmaps.length) addRoadmapByKey("Placement Ready");
    if (!notes.length && DATA.NOTES.length) notes.push(DATA.NOTES[0]);
    if (!practices.length) addPracticeByKey("Data Structures and Algorithms");

    return {
      courses: courses.slice(0, 2),
      roadmaps: roadmaps.slice(0, 2),
      notes: notes.slice(0, 2),
      practices: practices.slice(0, 2)
    };
  }

  // ── Shared Reusable Auth Card (Dashboard & Interview Hub) ──
  function renderAuthCard(container, options) {
    if (!container) return;
    options = options || {};
    var mode = options.initialMode || "login";

    function passwordField(id, label, autocomplete) {
      return '<label>' + label +
        '<span class="auth-password-wrap">' +
        '<input id="' + id + '" type="password" autocomplete="' + autocomplete + '" required>' +
        '<button class="auth-password-toggle" type="button" data-password-toggle="' + id + '" aria-label="Show password">Show</button>' +
        '</span>' +
        '</label>';
    }

    function request(endpoint, payload) {
      return fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }).then(function (response) {
        return response.text().then(function (text) {
          var data;
          try {
            data = JSON.parse(text);
          } catch (e) {
            throw new Error("Authentication server returned an invalid response.");
          }
          if (!response.ok || !data || !data.success) {
            throw new Error((data && data.error) || "Authentication failed.");
          }
          return data;
        });
      });
    }

    function draw() {
      var isLogin = mode === "login";
      var isForgot = mode === "forgot";
      var isReset = mode === "reset";
      var formFields = "";
      var actionLabel = "";

      if (isForgot) {
        formFields = '<label>Email address<input id="auth-email" type="email" autocomplete="email" required></label>';
        actionLabel = "Send reset link";
      } else if (isReset) {
        formFields = passwordField("auth-pass", "New password", "new-password") +
          passwordField("auth-confirm", "Confirm new password", "new-password");
        actionLabel = "Save new password";
      } else {
        formFields =
          '<label>Email address<input id="auth-email" type="email" autocomplete="email" required></label>' +
          passwordField("auth-pass", "Password", "current-password");
        actionLabel = "Sign In";
      }

      var googleBlock = isLogin
        ? '<div class="auth-divider" aria-hidden="true"><span>OR CONTINUE WITH</span></div>' +
          '<button type="button" class="auth-google-btn is-checking" id="auth-google-btn" disabled aria-describedby="auth-google-note">' +
            '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">' +
            '<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>' +
            '<path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>' +
            '<path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>' +
            '<path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>' +
            '</svg><span>Continue with Google</span>' +
          '</button>' +
          '<p class="auth-google-note" id="auth-google-note" role="status" aria-live="polite">Checking Google sign-in availability…</p>'
        : '';

      container.innerHTML =
        '<div class="' + (options.isPage ? 'auth-card' : 'card auth-card') + '">' +
        (isForgot
          ? '<h3>Forgot your password?</h3><p class="auth-description">Enter your account email and we’ll send a secure reset link if it matches an account.</p>'
          : isReset
            ? '<h3>Set a new password</h3><p class="auth-description">Choose a new password with at least 8 characters.</p>'
            : '') +
        '<form class="auth-form" id="auth-form" novalidate>' +
        formFields +
        (isLogin ? '<button class="auth-secondary auth-forgot" type="button" id="auth-forgot">Forgot password?</button>' : '') +
        '<p id="auth-feedback" class="auth-feedback" role="status" aria-live="polite"></p>' +
        '<button class="btn" id="auth-submit-btn" type="submit">' + actionLabel + '</button>' +
        (isForgot || isReset ? '<button class="auth-secondary auth-back-link" type="button" id="auth-back">Back to Sign In</button>' : '') +
        '</form>' +
        googleBlock +
        '</div>';

      // The Google option is always present on the login screen. It starts
      // disabled while the backend status is checked, becomes enabled only
      // when the backend reports a real OAuth client, and stays disabled with
      // a helpful message otherwise. Email/password login never depends on it.
      if (isLogin) {
        var apiRoot = (window.ASPIREX_API_BASE || "").replace(/\/$/, "");
        var googleButton = $("auth-google-btn");
        var googleNote = $("auth-google-note");
        var googleReady = false;

        function setGoogleUnavailable(message) {
          googleReady = false;
          if (!googleButton) return;
          googleButton.disabled = true;
          googleButton.classList.remove("is-checking", "is-ready", "is-loading");
          googleButton.classList.add("is-unavailable");
          googleButton.setAttribute("aria-disabled", "true");
          if (googleNote) {
            googleNote.textContent = message;
            googleNote.className = "auth-google-note";
            googleNote.hidden = false;
          }
        }

        function setGoogleReady() {
          googleReady = true;
          if (!googleButton) return;
          googleButton.disabled = false;
          googleButton.classList.remove("is-checking", "is-unavailable", "is-loading");
          googleButton.classList.add("is-ready");
          googleButton.removeAttribute("aria-disabled");
          if (googleNote) {
            googleNote.textContent = "";
            googleNote.hidden = true;
          }
        }

        function applyGoogleError() {
          if (!options.googleError || !googleNote) return;
          if (options.googleError === "not_configured") {
            setGoogleUnavailable("Google sign-in is temporarily unavailable.");
            return;
          }
          if (googleReady) {
            googleNote.textContent = "Google sign-in could not be completed. Please try again or use your email and password.";
            googleNote.className = "auth-google-note error";
            googleNote.hidden = false;
          }
        }

        if (googleButton) {
          googleButton.onclick = function () {
            if (!googleReady || googleButton.disabled) return;
            googleButton.disabled = true;
            googleButton.classList.remove("is-ready");
            googleButton.classList.add("is-loading");
            if (googleNote) {
              googleNote.textContent = "Redirecting to Google…";
              googleNote.className = "auth-google-note";
              googleNote.hidden = false;
            }
            var returnTo = location.origin + location.pathname + "#home";
            window.location.assign(apiRoot + "/api/auth/google/start?returnTo=" + encodeURIComponent(returnTo));
          };
        }

        fetch(apiRoot + "/api/auth/google/status", { credentials: "include" })
          .then(function (response) {
            if (!response.ok) throw new Error("Google status request failed.");
            return response.json();
          })
          .then(function (data) {
            if (data && data.configured) setGoogleReady();
            else setGoogleUnavailable("Google sign-in is temporarily unavailable.");
            applyGoogleError();
          })
          .catch(function () {
            setGoogleUnavailable("Google sign-in is temporarily unavailable.");
            applyGoogleError();
          });
      }

      var forgotButton = $("auth-forgot");
      if (forgotButton) forgotButton.onclick = function () { mode = "forgot"; draw(); };
      var backButton = $("auth-back");
      if (backButton) backButton.onclick = function () { mode = "login"; draw(); };

      container.querySelectorAll("[data-password-toggle]").forEach(function (toggle) {
        toggle.onclick = function () {
          var input = $(toggle.getAttribute("data-password-toggle"));
          var showing = input.type === "password";
          input.type = showing ? "text" : "password";
          toggle.textContent = showing ? "Hide" : "Show";
          toggle.setAttribute("aria-label", showing ? "Hide password" : "Show password");
        };
      });

      var form = $("auth-form");
      var submitBtn = $("auth-submit-btn");
      var feedback = $("auth-feedback");

      function showFeedback(message, kind) {
        feedback.textContent = message;
        feedback.className = "auth-feedback " + kind;
      }

      form.onsubmit = function (event) {
        event.preventDefault();
        feedback.textContent = "";
        feedback.className = "auth-feedback";

        var payload = {};
        var endpoint = "";
        var pendingLabel = "";
        if (isForgot) {
          payload.email = ($("auth-email").value || "").trim();
          endpoint = "/api/auth/forgot-password";
          pendingLabel = "Sending reset link...";
        } else if (isReset) {
          payload.token = options.resetToken;
          payload.password = $("auth-pass").value || "";
          if (payload.password.length < 8) {
            showFeedback("Password must be at least 8 characters.", "error");
            return;
          }
          if (payload.password !== $("auth-confirm").value) {
            showFeedback("The passwords do not match.", "error");
            return;
          }
          endpoint = "/api/auth/reset-password";
          pendingLabel = "Saving password...";
        } else {
          payload.email = ($("auth-email").value || "").trim();
          payload.password = $("auth-pass").value || "";
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) {
            showFeedback("Please enter a valid email address.", "error");
            return;
          }
          if (!payload.password) {
            showFeedback("Please enter your password.", "error");
            return;
          }
          endpoint = "/api/auth/login";
          pendingLabel = "Signing in...";
        }

        if (isForgot && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) {
          showFeedback("Please enter a valid email address.", "error");
          return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = pendingLabel;
        request(endpoint, payload)
          .then(function (data) {
            if (isForgot) {
              showFeedback(data.message || "If an account exists for this address, a reset link has been sent.", "success");
              submitBtn.disabled = false;
              submitBtn.textContent = actionLabel;
              return;
            }
            applyAuthSession(data);
            if (isReset) {
              toast("Your password has been updated.");
            } else {
              toast("Welcome, " + data.user.name + "!");
            }
            if (typeof options.onSuccess === "function") options.onSuccess(data.user);
            else dash();
          })
          .catch(function (error) {
            var message = error && error.message;
            if (window.location.protocol === "file:") {
              message = "Open ASPIREX through its server URL to use student accounts.";
            } else if (!message) {
              message = "Network error while contacting the authentication server.";
            }
            showFeedback(message, "error");
            submitBtn.disabled = false;
            submitBtn.textContent = actionLabel;
          });
      };
    }

    draw();
  }

  function renderInterviewStatusBanner() {
    var banner = $("interview-status-banner");
    if (!banner) return;

    var aiLabel = !aiBackendStatus.checked
      ? "Checking Voice AI service..."
      : (aiBackendStatus.liveAvatarConfigured
        ? "LiveAvatar Video + Adaptive AI Ready"
        : (aiBackendStatus.geminiConfigured
          ? "Gemini Adaptive AI + Voice Studio Ready"
          : (aiBackendStatus.openaiConfigured
            ? "OpenAI Realtime Voice Studio Ready"
            : "Interactive Voice AI Studio Ready (Browser Speech + Adaptive Rubric)")));
    var aiClass = "ai-status-dot";

    var studentHtml = S.user
      ? '<div><b>' + E(S.user.name) + '</b> <small style="color:var(--mut)">(' + E(S.user.email) + ')</small></div>'
      : '<div><b>Guest Mode</b><br><small style="color:var(--mut)">Sign in to save interview attempts &amp; progress to your student account.</small></div>';

    var authAction = S.user
      ? '<a class="btn g lb" href="#dashboard">My Account</a>'
      : "";

    banner.innerHTML =
      '<div class="interview-status-bar">' +
      studentHtml +
      '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
      '<span class="' + aiClass + '">' + E(aiLabel) + '</span>' +
      authAction +
      '</div>' +
      '</div>';

  }

  function renderInterviewHistoryPanel() {
    var panel = $("interview-history-panel");
    if (!panel) return;

    if (!S.user) {
      panel.innerHTML =
        '<div class="card">' +
        '<h3>📊 Your Private Interview History</h3>' +
        '<p style="color:var(--mut);margin-top:6px">Sign in with your student account to track scores across Technical, HR, Coding, Core CS, Resume, Company, and GD rounds. Each student\'s history is strictly isolated.</p>' +
        '<div style="margin-top:14px"><a class="btn lb" href="#dashboard">Sign In / Create Account →</a></div>' +
        '</div>';
      return;
    }

    var list = S.interviews || [];
    if (!list.length) {
      panel.innerHTML =
        '<div class="card">' +
        '<h3>📊 Your Private Interview History</h3>' +
        '<p style="color:var(--mut);margin-top:6px">No completed interview sessions yet for <b>' + E(S.user.name) + '</b>. Choose any track above to start your first AI mock interview!</p>' +
        '</div>';
      return;
    }

    var avgPct = Math.round(list.reduce(function (acc, item) { return acc + (item.percentage || 0); }, 0) / list.length);
    var bestPct = Math.max.apply(null, list.map(function (item) { return item.percentage || 0; }));

    var rowsHtml = list.map(function (item, idx) {
      var detailsHtml = (item.details || []).map(function (d, qIdx) {
        return (
          '<div style="padding:10px 12px;border-radius:10px;background:var(--card);border:1px solid var(--bd);margin-top:8px">' +
          '<div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">' +
          '<b style="font-size:0.86rem">Q' + (qIdx + 1) + ': ' + E(d.question) + '</b>' +
          '<span style="font-weight:700;color:' + (d.skipped ? "var(--mut)" : "var(--b)") + '">' +
          (d.skipped ? "Skipped (Not Scored)" : (d.score + "/10")) +
          '</span>' +
          '</div>' +
          (d.userAns ? '<p style="font-size:0.82rem;color:var(--mut);margin-top:6px"><b>Your Answer:</b> ' + E(d.userAns.slice(0, 260)) + (d.userAns.length > 260 ? "..." : "") + '</p>' : "") +
          (d.idealAnswer ? '<p style="font-size:0.82rem;color:var(--tx);margin-top:4px"><b>Suggested Ideal Answer:</b> ' + E(d.idealAnswer) + '</p>' : "") +
          '</div>'
        );
      }).join("");

      return (
        '<div class="history-item-card">' +
        '<div class="history-item-top">' +
        '<div>' +
        '<b style="font-size:1.02rem">' + E(item.track || item.role) + '</b>' +
        '<span class="tech-tag" style="margin-left:8px">' + E(item.role || "") + '</span><br>' +
        '<small style="color:var(--mut)">' + E(item.date) + ' · ' + E(item.difficulty || "Medium") + ' · ' + E(item.mode || "Text") + ' · ' + E(item.evaluatedCount || item.questionsCount || 0) + ' answered</small>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
        '<span class="score-pill" style="font-size:0.9rem;padding:4px 12px">' + item.score + '/10 (' + item.percentage + '%)</span>' +
        '<button class="icon-btn btn-toggle-hist-detail" data-idx="' + idx + '">Details ▾</button>' +
        (item.id ? '<button class="icon-btn btn-del-hist" data-id="' + E(item.id) + '" style="color:var(--bad)">Delete</button>' : "") +
        '</div>' +
        '</div>' +
        '<div class="history-mini-rubric">' +
        '<span>Tech: <b>' + (item.technicalScore || "-") + '</b></span>' +
        '<span>Comm: <b>' + (item.communicationScore || "-") + '</b></span>' +
        '<span>Problem-Solving: <b>' + (item.problemSolvingScore || "-") + '</b></span>' +
        '<span>Relevance: <b>' + (item.relevanceScore || "-") + '</b></span>' +
        '<span>Clarity: <b>' + (item.clarityScore || "-") + '</b></span>' +
        '</div>' +
        '<div id="hist-detail-' + idx + '" style="display:none">' + detailsHtml + '</div>' +
        '</div>'
      );
    }).join("");

    panel.innerHTML =
      '<div class="card">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:16px">' +
      '<div>' +
      '<h3>📊 Interview History &amp; Progress (' + E(S.user.name) + ')</h3>' +
      '<small style="color:var(--mut)">Sessions: <b>' + list.length + '</b> · Average: <b>' + avgPct + '%</b> · Best: <b>' + bestPct + '%</b></small>' +
      '</div>' +
      '</div>' +
      rowsHtml +
      '</div>';

    panel.querySelectorAll(".btn-toggle-hist-detail").forEach(function (btn) {
      btn.onclick = function () {
        var el = $("hist-detail-" + btn.getAttribute("data-idx"));
        if (!el) return;
        var open = el.style.display === "none";
        el.style.display = open ? "block" : "none";
        btn.textContent = open ? "Hide ▴" : "Details ▾";
      };
    });

    panel.querySelectorAll(".btn-del-hist").forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute("data-id");
        if (!confirm("Delete this interview attempt from your account history?")) return;
        fetch("/api/interviews/" + encodeURIComponent(id), { method: "DELETE" })
          .then(function (r) { return r.json(); })
          .then(function (d) {
            if (d && d.success) {
              S.interviews = S.interviews.filter(function (x) { return x.id !== id; });
              renderInterviewHistoryPanel();
              renderInterviewDashboard("All Interviews");
              toast("Interview attempt deleted.");
            }
          })
          .catch(function () { toast("Failed to delete attempt."); });
      };
    });
  }

  function initInterviews() {
    var tracks = Object.keys(DATA.INTERVIEWS || {});
    renderInterviewStatusBanner();
    pills("ip", ["All Interviews"].concat(tracks), function (selected) {
      renderInterviewDashboard(selected);
    });
  }

  // ── 1. Interview Dashboard ──
  function renderInterviewDashboard(filterKey) {
    if (typeof cleanupConversationalInterview === "function") cleanupConversationalInterview();
    stopSpeechAndMic();
    stopInterviewMedia();
    if (interviewTimerInterval) { clearInterval(interviewTimerInterval); interviewTimerInterval = null; }

    var dashView = $("interview-dashboard-view");
    var configView = $("interview-config-view");
    var roomView = $("interview-room-view");
    if (!dashView || !configView || !roomView) return;

    dashView.style.display = "block";
    configView.style.display = "none";
    roomView.style.display = "none";

    renderInterviewStatusBanner();
    renderInterviewHistoryPanel();

    var grid = $("interview-tracks-grid");
    if (!grid) return;
    grid.innerHTML = "";

    var tracks = Object.keys(DATA.INTERVIEWS || {});
    if (filterKey && filterKey !== "All Interviews") {
      tracks = tracks.filter(function (t) { return t === filterKey; });
    }

    tracks.forEach(function (tKey) {
      var track = DATA.INTERVIEWS[tKey];
      var d = document.createElement("div");
      d.className = "interview-track-card fade-up";

      var attempts = S.user
        ? (S.interviews || []).filter(function (item) { return item.track === tKey || item.role === tKey; })
        : [];
      var latestAttempt = attempts[0];
      var statusBadge = latestAttempt
        ? '<span class="tech-tag" style="color:var(--ok);border-color:var(--ok)">Latest: ' + latestAttempt.percentage + '% (' + attempts.length + 'x)</span>'
        : '<span class="tech-tag">Ready to Practice</span>';

      d.innerHTML =
        '<div>' +
        '<div class="track-header">' +
        '<div style="display:flex;align-items:center;gap:12px">' +
        '<div class="ic" style="font-size:1.8rem;margin:0">' + (track.icon || "🤖") + '</div>' +
        '<div>' +
        '<h3 style="margin:0;font-size:1.15rem">' + E(tKey) + '</h3>' +
        '<small style="color:var(--mut)">' + E(track.role) + '</small>' +
        '</div>' +
        '</div>' +
        statusBadge +
        '</div>' +

        '<div style="margin:14px 0 10px;padding:12px;border-radius:12px;background:color-mix(in srgb,var(--bg) 60%,transparent);border:1px solid var(--bd);display:flex;align-items:center;gap:12px">' +
        '<div class="interviewer-avatar" style="width:42px;height:42px;font-size:1.3rem">' + (track.avatar || "👨‍💻") + '</div>' +
        '<div>' +
        '<b style="font-size:0.92rem">' + E(track.interviewer) + '</b><br>' +
        '<small style="color:var(--mut)">' + E(track.title) + '</small>' +
        '</div>' +
        '</div>' +

        '<div class="meta" style="margin:12px 0">' +
        '<span>' + (track.isCoding ? "💻 Code Editor" : (track.isResumeBased ? "📄 Resume Upload" : "🤖 AI Generated")) + '</span>' +
        '<span>🎙️ Text &amp; Voice</span>' +
        '<span>⚡ Dynamic Follow-ups</span>' +
        '</div>' +
        '</div>' +

        '<div style="margin-top:16px">' +
        '<button class="btn" style="width:100%;text-align:center">' +
        'Configure &amp; Start Session 🚀' +
        '</button>' +
        '</div>';

      d.querySelector("button").onclick = function () {
        openInterviewConfig(tKey);
      };

      grid.appendChild(d);
    });

    addTilt();
    observeAll();
  }

  // ── 2. Interviewer Selection & Configuration ──
  function inferInterviewTypeFromTrack(trackKey) {
    var lower = String(trackKey || "").toLowerCase();
    if (lower.indexOf("coding") >= 0) return "Coding";
    if (lower.indexOf("behav") >= 0) return "Behavioral";
    if (lower.indexOf("hr") >= 0) return "HR";
    if (lower.indexOf("mixed") >= 0) return "Mixed";
    return "Technical";
  }

  function openInterviewConfig(trackKey) {
    activeTrackKey = trackKey;
    activeTrackConfig.interviewType = inferInterviewTypeFromTrack(trackKey);
    var track = DATA.INTERVIEWS[trackKey];
    var dashView = $("interview-dashboard-view");
    var configView = $("interview-config-view");
    var roomView = $("interview-room-view");
    if (!dashView || !configView || !roomView || !track) return;

    dashView.style.display = "none";
    configView.style.display = "block";
    roomView.style.display = "none";
    renderInterviewConfiguration(trackKey);
  }

  function renderInterviewerSelection(trackKey) {
    var configView = $("interview-config-view");
    var track = DATA.INTERVIEWS[trackKey];
    if (!configView || !track) return;

    var options = [
      { gender: "male", name: "Alex Morgan", type: "Male AI Interviewer", avatarId: "male-professional-v1", voiceLabel: "Natural Male Voice" },
      { gender: "female", name: "Jordan Lee", type: "Female AI Interviewer", avatarId: "female-professional-v1", voiceLabel: "Natural Female Voice" }
    ];
    var providerOptions = { avatars: {}, voices: [] };
    configView.innerHTML =
      '<div class="interview-config-modal-card interviewer-selection-screen">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;gap:10px;flex-wrap:wrap">' +
      '<span class="chip">' + (track.icon || "🤖") + " " + E(trackKey) + '</span>' +
      '<button class="btn g" id="btn-cancel-interviewer" style="padding:6px 14px;font-size:0.84rem">← Back to Tracks</button>' +
      '</div>' +
      '<h2>Choose Your AI Interviewer</h2>' +
      '<p class="interviewer-selection-copy">Select your Male or Female AI interviewer, preview their voice and lip-synced expressions, and customize speaking style.</p>' +
      '<div class="live-avatar-provider-note" id="interviewer-provider-note" role="status">Interactive 2D Voice Avatar ready · Checking optional LiveAvatar video...</div>' +
      '<div class="interviewer-choice-grid">' +
      options.map(function (option) {
        var selected = interviewerSettings.interviewerGender === option.gender;
        return '<article class="interviewer-choice-card' + (selected ? ' selected' : '') + '" data-gender="' + option.gender + '">' +
          '<div class="interviewer-choice-avatar live-avatar-choice-preview" id="interviewer-preview-' + option.gender + '">' +
            '<span class="live-avatar-preview-placeholder">Loading interviewer avatar...</span>' +
          '</div>' +
          '<div class="interviewer-choice-heading"><div><h3>' + option.name + '</h3><span>' + option.type + '</span></div>' +
          '<span class="interviewer-selected-indicator" aria-hidden="true">✓ Selected</span></div>' +
          '<p class="live-avatar-option-name">' + option.voiceLabel + ' · Synchronized lip animation &amp; real-time voice.</p>' +
          '<div class="interviewer-choice-actions">' +
          '<button type="button" class="btn g lb interviewer-select-btn" data-gender="' + option.gender + '">' + (selected ? 'Selected' : 'Select interviewer') + '</button>' +
          '<button type="button" class="icon-btn interviewer-voice-preview" data-gender="' + option.gender + '">🔊 Preview voice</button>' +
          '</div>' +
          '</article>';
      }).join("") +
      '</div>' +
      '<div class="interviewer-preferences">' +
      '<div class="config-item"><label for="interviewer-personality">Interviewer personality</label>' +
      '<select id="interviewer-personality">' +
      '<option value="professional">Professional interviewer</option>' +
      '<option value="friendly">Friendly interviewer</option>' +
      '<option value="strict-corporate">Strict corporate interviewer</option>' +
      '</select><small>Changes communication style only; interview difficulty and scoring stay fair and unchanged.</small></div>' +
      '<div class="config-item"><label for="interviewer-language">Interview language</label>' +
      '<select id="interviewer-language">' +
      '<option value="en">English</option><option value="hi">Hindi</option><option value="es">Spanish</option>' +
      '<option value="fr">French</option><option value="de">German</option><option value="ja">Japanese</option>' +
      '<option value="pt">Portuguese</option><option value="it">Italian</option><option value="ko">Korean</option>' +
      '</select><small>Applies to voice recognition &amp; speech synthesis.</small></div>' +
      '<div class="config-item" id="liveavatar-voice-config-wrap"><label for="interviewer-liveavatar-voice">Interviewer voice</label>' +
      '<select id="interviewer-liveavatar-voice"><option value="">ASPIREX Built-in Natural Voice</option></select>' +
      '<small>Uses Gemini Neural Voice when configured, or natural browser speech.</small></div>' +
      '<div class="config-item"><label for="interviewer-speed">Speaking speed <span id="interviewer-speed-value">' + Number(interviewerSettings.speakingSpeed || 1).toFixed(1) + '×</span></label>' +
      '<input id="interviewer-speed" type="range" min="0.8" max="1.2" step="0.1" value="' + Number(interviewerSettings.speakingSpeed || 1) + '">' +
      '<small>Adjust the voice pace for this session.</small></div>' +
      '</div>' +
      '<audio id="liveavatar-voice-preview-audio" controls style="display:none;width:100%;margin-top:12px"></audio>' +
      '<div class="interviewer-selection-footer"><span>Click "Preview voice" to hear your interviewer speak before configuring the session.</span>' +
      '<button class="btn" id="btn-confirm-interviewer">Confirm Interviewer &amp; Continue →</button></div>' +
      '</div>';

    $("interviewer-personality").value = interviewerSettings.interviewerPersonality;
    $("interviewer-language").value = interviewerSettings.spokenLanguage || "en";

    // Render interactive SVG talking avatar previews immediately
    previewAvatarCtrls = {};
    options.forEach(function (option) {
      var mount = $("interviewer-preview-" + option.gender);
      if (mount && window.AspirexAvatar && window.AspirexAvatar.render) {
        previewAvatarCtrls[option.gender] = window.AspirexAvatar.render(mount, {
          gender: option.gender,
          avatarId: option.avatarId,
          personality: interviewerSettings.interviewerPersonality,
          size: "medium",
          showStatusPill: false
        });
      }
    });

    function renderProviderVoiceOptions() {
      var voiceSelect = $("interviewer-liveavatar-voice");
      if (!voiceSelect) return;
      var gender = interviewerSettings.interviewerGender;
      var lang = $("interviewer-language").value;
      var avatar = providerOptions.avatars[gender] || {};
      var genderVoices = (providerOptions.voices || []).filter(function (voice) {
        return !voice.gender || String(voice.gender).toLowerCase() === gender;
      });
      var languageVoices = genderVoices.filter(function (voice) {
        return !voice.language || String(voice.language).toLowerCase().indexOf(lang) === 0;
      });
      var voices = languageVoices.length ? languageVoices : genderVoices;
      var defaultVoiceId = avatar.voiceId || (avatar.defaultVoice && avatar.defaultVoice.id) || "";
      if (defaultVoiceId && !voices.some(function (voice) { return voice.id === defaultVoiceId; })) {
        voices.unshift({
          id: defaultVoiceId,
          name: (avatar.defaultVoice && avatar.defaultVoice.name) || "Avatar default voice",
          language: lang
        });
      }
      if (voices.length) {
        voiceSelect.innerHTML = voices.map(function (voice) {
          var languageLabel = voice.language ? " · " + voice.language : "";
          return '<option value="' + E(voice.id) + '">' + E(voice.name) + E(languageLabel) + '</option>';
        }).join("");
        voiceSelect.disabled = false;
        voiceSelect.value = voices.some(function (voice) { return voice.id === interviewerSettings.liveAvatarVoiceId; })
          ? interviewerSettings.liveAvatarVoiceId
          : defaultVoiceId || voices[0].id;
        interviewerSettings.liveAvatarVoiceId = voiceSelect.value;
      } else {
        voiceSelect.innerHTML = '<option value="">ASPIREX Natural Voice (' + (gender === "male" ? "Male · Puck" : "Female · Kore") + ')</option>';
        voiceSelect.disabled = false;
        interviewerSettings.liveAvatarVoiceId = "";
      }
    }

    if (aiBackendStatus.liveAvatarConfigured) {
      fetch("/api/interview/liveavatar/options")
        .then(function (response) {
          return response.json().then(function (data) {
            if (!response.ok || !data || !data.success) {
              throw new Error((data && data.error) || "LiveAvatar options are unavailable.");
            }
            return data;
          });
        })
        .then(function (data) {
          providerOptions = data;
          var note = $("interviewer-provider-note");
          if (note) {
            note.textContent = data.sandbox
              ? "LiveAvatar Sandbox active (Wayne male preview). Built-in interactive avatar remains available for both male & female."
              : "LiveAvatar video provider is connected. Your interviewer will stream live video in the studio.";
            note.classList.toggle("warning", Boolean(data.sandbox));
          }
          options.forEach(function (option) {
            var avatar = providerOptions.avatars[option.gender];
            var mount = $("interviewer-preview-" + option.gender);
            if (!mount || !avatar) return;
            option.name = avatar.name || option.name;
            var heading = mount.parentNode.querySelector(".interviewer-choice-heading h3");
            var description = mount.parentNode.querySelector(".live-avatar-option-name");
            if (heading) heading.textContent = option.name;
            if (description && avatar.defaultVoice && avatar.defaultVoice.name) {
              description.textContent = "LiveAvatar · " + avatar.defaultVoice.name + " · live video during your session.";
            }
            if (avatar.previewUrl) {
              if (previewAvatarCtrls[option.gender]) {
                try { previewAvatarCtrls[option.gender].destroy(); } catch (e) {}
                delete previewAvatarCtrls[option.gender];
              }
              mount.innerHTML = '<img src="' + E(avatar.previewUrl) + '" alt="' + E(option.name) + ' LiveAvatar preview" loading="lazy">' +
                '<span class="live-avatar-preview-label">LiveAvatar preview</span>';
            }
          });
          renderProviderVoiceOptions();
        })
        .catch(function () {
          var note = $("interviewer-provider-note");
          if (note) note.textContent = "Interactive ASPIREX Voice Avatar ready (Male & Female voices active).";
          renderProviderVoiceOptions();
        });
    } else {
      var noteEl = $("interviewer-provider-note");
      if (noteEl) {
        noteEl.textContent = "ASPIREX Interactive Voice Avatar ready · Real-time lip-sync, natural speech synthesis & adaptive AI.";
      }
      renderProviderVoiceOptions();
    }

    $("interviewer-speed").oninput = function () {
      interviewerSettings.speakingSpeed = Number(this.value);
      $("interviewer-speed-value").textContent = interviewerSettings.speakingSpeed.toFixed(1) + "×";
    };
    $("interviewer-personality").onchange = function () {
      interviewerSettings.interviewerPersonality = this.value;
      Object.values(previewAvatarCtrls).forEach(function (ctrl) {
        if (ctrl && ctrl.setPersonality) ctrl.setPersonality(interviewerSettings.interviewerPersonality);
      });
    };
    $("interviewer-language").onchange = function () {
      interviewerSettings.spokenLanguage = this.value;
      renderProviderVoiceOptions();
    };
    $("interviewer-liveavatar-voice").onchange = function () {
      interviewerSettings.liveAvatarVoiceId = this.value;
    };

    configView.querySelectorAll(".interviewer-select-btn").forEach(function (btn) {
      btn.onclick = function () {
        var chosen = options.find(function (option) { return option.gender === btn.dataset.gender; });
        if (!chosen) return;
        interviewerSettings.interviewerGender = chosen.gender;
        interviewerSettings.interviewerAvatarId = chosen.avatarId;
        interviewerSettings.interviewerVoiceId = chosen.gender === "male" ? "Puck" : "Kore";
        renderProviderVoiceOptions();
        configView.querySelectorAll(".interviewer-choice-card").forEach(function (card) {
          var isSelected = card.dataset.gender === chosen.gender;
          card.classList.toggle("selected", isSelected);
          var selectBtn = card.querySelector(".interviewer-select-btn");
          if (selectBtn) selectBtn.textContent = isSelected ? "Selected" : "Select interviewer";
        });
      };
    });
    configView.querySelectorAll(".interviewer-voice-preview").forEach(function (btn) {
      btn.onclick = function () {
        var option = options.find(function (item) { return item.gender === btn.dataset.gender; });
        if (!option) return;
        interviewerSettings.interviewerGender = option.gender;
        interviewerSettings.interviewerAvatarId = option.avatarId;
        interviewerSettings.interviewerVoiceId = option.gender === "male" ? "Puck" : "Kore";
        renderProviderVoiceOptions();
        configView.querySelectorAll(".interviewer-choice-card").forEach(function (card) {
          var isSelected = card.dataset.gender === option.gender;
          card.classList.toggle("selected", isSelected);
          var selectBtn = card.querySelector(".interviewer-select-btn");
          if (selectBtn) selectBtn.textContent = isSelected ? "Selected" : "Select interviewer";
        });

        var voiceSelect = $("interviewer-liveavatar-voice");
        var voiceId = voiceSelect && voiceSelect.value;
        var previewLine = "Hello! I'm " + option.name + ", your AI interviewer today. Let's have a great session.";
        var ctrl = previewAvatarCtrls[option.gender];

        if (aiBackendStatus.liveAvatarConfigured && voiceId) {
          btn.disabled = true;
          fetch("/api/interview/liveavatar/voice-preview?voiceId=" + encodeURIComponent(voiceId))
            .then(function (response) {
              return response.json().then(function (data) {
                if (!response.ok || !data || !data.success) throw new Error((data && data.error) || "Preview unavailable");
                return data;
              });
            })
            .then(function (data) {
              var audio = $("liveavatar-voice-preview-audio");
              audio.src = "data:" + data.mimeType + ";base64," + data.audio;
              audio.style.display = "block";
              return audio.play();
            })
            .catch(function () {
              if (ctrl) ctrl.setState("speaking");
              readAloud(previewLine, interviewerSettings, true, function () {
                if (ctrl) ctrl.setState("listening");
              });
            })
            .finally(function () { btn.disabled = false; });
        } else {
          if (ctrl) ctrl.setState("speaking");
          if (window.AspirexInterviewUI && window.AspirexInterviewUI.speak) {
            window.AspirexInterviewUI.speak(
              previewLine,
              interviewerSettings,
              function () { if (ctrl) ctrl.setState("speaking"); },
              function () { if (ctrl && ctrl.pulseSyllable) ctrl.pulseSyllable(0.75); },
              function () { if (ctrl) ctrl.setState("listening"); }
            );
          } else {
            readAloud(previewLine, interviewerSettings, true, function () {
              if (ctrl) ctrl.setState("listening");
            });
          }
        }
      };
    });
    $("btn-cancel-interviewer").onclick = function () {
      renderInterviewDashboard("All Interviews");
    };
    $("btn-confirm-interviewer").onclick = function () {
      interviewerSettings.interviewerPersonality = $("interviewer-personality").value;
      interviewerSettings.spokenLanguage = $("interviewer-language").value;
      interviewerSettings.liveAvatarVoiceId = $("interviewer-liveavatar-voice").value || "";
      interviewerSettings.speakingSpeed = Number($("interviewer-speed").value) || 1;
      renderInterviewConfiguration(trackKey);
    };
  }

  // ── 3. Interview Configuration ──
  function renderInterviewConfiguration(trackKey) {
    activeTrackKey = trackKey;
    var track = DATA.INTERVIEWS[trackKey];
    var dashView = $("interview-dashboard-view");
    var configView = $("interview-config-view");
    var roomView = $("interview-room-view");
    if (!dashView || !configView || !roomView || !track) return;

    dashView.style.display = "none";
    configView.style.display = "block";
    roomView.style.display = "none";

    var isResume = Boolean(track.isResumeBased);
    var currentType = activeTrackConfig.interviewType || inferInterviewTypeFromTrack(trackKey);
    var isCoding = Boolean(track.isCoding) || currentType === "Coding" || currentType === "Mixed";
    var isGD = Boolean(track.isGD);
    var isCompany = trackKey === "Company-Based Practice Interview";

    sessionResumePayload = null;
    sessionExtractedMeta = null;

    var presetsHtml = (track.rolePresets || []).map(function (rp) {
      return '<button type="button" class="icon-btn role-preset-btn" style="font-size:0.76rem;padding:4px 10px">' + E(rp) + '</button>';
    }).join("");

    var techPresets = ["JavaScript / Node.js", "Python", "Java / Spring Boot", "React / TypeScript", "SQL / DBMS", "System Design"];
    var techPresetsHtml = techPresets.map(function (tp) {
      return '<button type="button" class="icon-btn tech-preset-btn" style="font-size:0.74rem;padding:3px 9px">' + E(tp) + '</button>';
    }).join("");

    configView.innerHTML =
      '<div class="interview-config-modal-card">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;gap:10px;flex-wrap:wrap">' +
      '<span class="chip">' + (track.icon || "🤖") + " " + E(trackKey) + '</span>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn g" id="btn-change-interviewer" style="padding:6px 14px;font-size:0.84rem">Voice &amp; Style Settings</button>' +
      '<button class="btn g" id="btn-cancel-config" style="padding:6px 14px;font-size:0.84rem">← Back to Tracks</button></div>' +
      '</div>' +

      '<h2>Configure Your AI Interview</h2>' +
      '<p style="color:var(--mut);font-size:0.94rem">Select your job role, technology, experience level, difficulty, interview type, duration, and AI interviewer avatar.</p>' +

      (isResume ?
        '<div style="margin:16px 0">' +
        '<label style="font-weight:700;font-size:0.92rem;display:block;margin-bottom:8px">Upload or Paste Your Resume (.pdf, .docx, .txt, .md):</label>' +
        '<div class="resume-drop-zone" id="resume-drop-zone">' +
        '<div style="font-size:2rem;margin-bottom:6px">📄</div>' +
        '<b>Select a resume file or paste text below</b>' +
        '<p style="color:var(--mut);font-size:0.84rem;margin-top:4px">Processed strictly in memory to generate questions from your real skills &amp; projects.</p>' +
        '<div style="margin:12px auto 0;display:flex;justify-content:center;gap:10px;flex-wrap:wrap">' +
        '<input type="file" id="resume-file-input" accept=".txt,.md,.pdf,.docx" style="max-width:300px;padding:8px;margin:0">' +
        '<button type="button" class="btn g lb" id="btn-clear-resume">Clear Resume Data</button>' +
        '</div>' +
        '<div id="resume-file-badge" style="margin-top:8px;font-size:0.82rem;color:var(--b)"></div>' +
        '<textarea id="resume-text-input" placeholder="Or paste your resume text here (Summary, Technical Skills, Projects, Experience)..." style="margin-top:12px;width:100%;max-width:100%;height:110px;font-size:0.85rem"></textarea>' +
        '</div>' +
        '<label class="consent-check-row">' +
        '<input type="checkbox" id="cfg-resume-consent">' +
        '<span><b>Privacy &amp; Consent:</b> I consent to ASPIREX analyzing my uploaded resume text in memory to generate tailored interview questions for this session. My resume file is never stored permanently on disk or shared with other students.</span>' +
        '</label>' +
        '</div>' : "") +

      '<div class="config-avatar-quick-row">' +
        '<div class="config-avatar-label"><b>AI Interviewer Avatar</b><small>Choose Male or Female interviewer with synchronized speech &amp; lip-sync</small></div>' +
        '<div class="config-avatar-pills">' +
          '<button type="button" class="avatar-gender-pill' + (interviewerSettings.interviewerGender === "female" ? " active" : "") + '" data-gender="female">' +
            '<span class="avatar-pill-preview" id="cfg-avatar-preview-female"></span>' +
            '<span><b>Jordan Lee</b><small>Female AI Interviewer</small></span>' +
          '</button>' +
          '<button type="button" class="avatar-gender-pill' + (interviewerSettings.interviewerGender === "male" ? " active" : "") + '" data-gender="male">' +
            '<span class="avatar-pill-preview" id="cfg-avatar-preview-male"></span>' +
            '<span><b>Alex Morgan</b><small>Male AI Interviewer</small></span>' +
          '</button>' +
        '</div>' +
      '</div>' +

      '<div class="config-grid">' +
      '<div class="config-item">' +
      '<label for="cfg-interview-type">Interview Type</label>' +
      '<select id="cfg-interview-type">' +
      '<option value="Technical"' + (currentType === "Technical" ? " selected" : "") + '>Technical</option>' +
      '<option value="HR"' + (currentType === "HR" ? " selected" : "") + '>HR</option>' +
      '<option value="Coding"' + (currentType === "Coding" ? " selected" : "") + '>Coding</option>' +
      '<option value="Behavioral"' + (currentType === "Behavioral" ? " selected" : "") + '>Behavioral</option>' +
      '<option value="Mixed"' + (currentType === "Mixed" ? " selected" : "") + '>Mixed (Technical + Coding + Behavioral)</option>' +
      '</select>' +
      '</div>' +

      '<div class="config-item">' +
      '<label for="cfg-role">Job Role</label>' +
      '<input type="text" id="cfg-role" value="' + E(track.role) + '" placeholder="e.g. Full Stack Software Engineer" style="max-width:100%" />' +
      (presetsHtml ? '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">' + presetsHtml + '</div>' : "") +
      '</div>' +

      '<div class="config-item">' +
      '<label for="cfg-tech">Technology / Focus Area</label>' +
      '<input type="text" id="cfg-tech" value="' + E(isCoding ? activeTrackConfig.language : (track.isGD ? "Communication & Tech Trends" : "JavaScript / Python / Full Stack")) + '" placeholder="e.g. Python, Java, React, SQL, System Design..." style="max-width:100%" />' +
      '<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:8px">' + techPresetsHtml + '</div>' +
      '</div>' +

      '<div class="config-item">' +
      '<label for="cfg-topic">Specific Topic (Optional)</label>' +
      '<input type="text" id="cfg-topic" value="" placeholder="e.g. Data Structures, Concurrency, Indexing..." style="max-width:100%" />' +
      '</div>' +

      (isCompany ?
        '<div class="config-item" style="grid-column:1 / -1">' +
        '<label for="cfg-company">Target Company / Hiring Pattern</label>' +
        '<select id="cfg-company">' +
        (track.companies || ["Amazon", "Google", "Microsoft", "TCS / Infosys / Wipro"]).map(function (c) {
          return '<option value="' + E(c) + '">' + E(c) + '</option>';
        }).join("") +
        '</select>' +
        '</div>' : "") +

      '<div class="config-item" id="cfg-lang-wrap" style="' + (isCoding ? "" : "display:none") + '">' +
      '<label for="cfg-lang">Coding Language</label>' +
      '<select id="cfg-lang">' +
      '<option value="JavaScript">JavaScript (Node / ES6)</option>' +
      '<option value="Python">Python 3</option>' +
      '<option value="Java">Java</option>' +
      '<option value="C++">C++</option>' +
      '</select>' +
      '</div>' +

      (isGD ?
        '<div class="config-item" style="grid-column:1 / -1">' +
        '<label for="cfg-gd-focus">Group Discussion Theme</label>' +
        '<select id="cfg-gd-focus">' +
        (track.gdTopics || []).map(function (t) {
          return '<option value="' + E(t) + '">' + E(t) + '</option>';
        }).join("") +
        '</select>' +
        '</div>' : "") +

      '<div class="config-item">' +
      '<label for="cfg-exp">Experience Level</label>' +
      '<select id="cfg-exp">' +
      '<option>Student / Fresher (0-1 Years)</option>' +
      '<option>Junior Developer (1-2 Years)</option>' +
      '<option>Mid-Level Engineer (3-5 Years)</option>' +
      '<option>Senior Engineer (5+ Years)</option>' +
      '</select>' +
      '</div>' +

      '<div class="config-item">' +
      '<label for="cfg-diff">Interview Difficulty</label>' +
      '<select id="cfg-diff">' +
      '<option value="Medium">Medium (Standard Assessment · Adaptive)</option>' +
      '<option value="Hard">Hard (Product / Tier-1 Round · Adaptive)</option>' +
      '<option value="Easy">Easy (Foundational Screening · Adaptive)</option>' +
      '</select>' +
      '</div>' +

      '<div class="config-item">' +
      '<label for="cfg-dur">Interview Duration</label>' +
      '<select id="cfg-dur">' +
      '<option value="5">5 Minutes (Quick Sprint)</option>' +
      '<option value="10">10 Minutes</option>' +
      '<option value="15" selected>15 Minutes</option>' +
      '<option value="20">20 Minutes</option>' +
      '<option value="30">30 Minutes</option>' +
      '</select>' +
      '</div>' +

      '<div class="config-item">' +
      '<label for="cfg-num">Target Questions</label>' +
      '<select id="cfg-num">' +
      '<option value="3">3 Main Topics + Follow-ups</option>' +
      '<option value="4" selected>4 Main Topics + Follow-ups</option>' +
      '<option value="5">5 Main Topics + Follow-ups</option>' +
      '<option value="7">7 Main Topics + Follow-ups</option>' +
      '</select>' +
      '</div>' +

      '<div class="config-item" style="grid-column:1 / -1">' +
      '<label for="cfg-mode">Conversation Mode</label>' +
      '<select id="cfg-mode">' +
      '<option value="Live Voice Conversation">Live Voice Conversation (AI Talking Avatar + Real-Time Mic STT)</option>' +
      '<option value="Hybrid (Voice + Text)">Hybrid (Voice Conversation + Editable Text Box)</option>' +
      '<option value="Text Mode">Text Mode (Typed Responses + Spoken AI Interviewer)</option>' +
      '</select>' +
      '</div>' +
      '</div>' +

      '<div class="integrity-policy-box">' +
      '<b>🛡️ Privacy, Permissions &amp; Strict Mode</b>' +
      '<p>Camera and microphone permissions are requested only when you confirm inside the studio. Raw video and audio are never saved. Strict mode avoids revealing hints or scores until your final report is generated.</p>' +
      '<div class="integrity-policy-checks">' +
      '<label><input type="checkbox" id="cfg-tab-integrity" checked> Auto-pause interview &amp; warn if tab loses visibility</label>' +
      '<label><input type="checkbox" id="cfg-fullscreen-mode"> Enter fullscreen studio when interview starts</label>' +
      '</div>' +
      '</div>' +

      '<div class="ai-disclaimer-pill" style="margin-bottom:18px;width:100%">' +
      'ℹ️ <b>Adaptive Interview Notice:</b> Questions adapt in difficulty based on your answers across Technical Correctness, Conceptual Understanding, Communication Clarity, Relevance, Problem-Solving, and Completeness.' +
      '</div>' +

      '<div id="cfg-status-box"></div>' +

      '<div style="display:flex;gap:12px;justify-content:flex-end;flex-wrap:wrap">' +
      '<button class="btn" id="btn-launch-room" style="padding:12px 28px;font-size:1rem">' +
      'Enter AI Interview Studio 🎙️' +
      '</button>' +
      '</div>' +
      '</div>';

    if (window.AspirexAvatar && window.AspirexAvatar.render) {
      ["female", "male"].forEach(function (g) {
        var el = $("cfg-avatar-preview-" + g);
        if (el) {
          window.AspirexAvatar.render(el, {
            gender: g,
            personality: interviewerSettings.interviewerPersonality,
            size: "small",
            showStatusPill: false
          });
        }
      });
    }

    configView.querySelectorAll(".avatar-gender-pill").forEach(function (pill) {
      pill.onclick = function () {
        var g = pill.dataset.gender === "male" ? "male" : "female";
        interviewerSettings.interviewerGender = g;
        interviewerSettings.interviewerAvatarId = g === "male" ? "male-professional-v1" : "female-professional-v1";
        interviewerSettings.interviewerVoiceId = g === "male" ? "Puck" : "Kore";
        configView.querySelectorAll(".avatar-gender-pill").forEach(function (p) {
          p.classList.toggle("active", p.dataset.gender === g);
        });
      };
    });

    configView.querySelectorAll(".role-preset-btn").forEach(function (btn) {
      btn.onclick = function () { $("cfg-role").value = btn.textContent; };
    });
    configView.querySelectorAll(".tech-preset-btn").forEach(function (btn) {
      btn.onclick = function () { $("cfg-tech").value = btn.textContent; };
    });

    if ($("cfg-interview-type")) {
      $("cfg-interview-type").onchange = function () {
        var val = this.value;
        activeTrackConfig.interviewType = val;
        var langWrap = $("cfg-lang-wrap");
        if (langWrap) langWrap.style.display = (val === "Coding" || val === "Mixed") ? "" : "none";
      };
    }

    if ($("cfg-lang") && $("cfg-tech")) {
      $("cfg-lang").onchange = function () { $("cfg-tech").value = this.value; };
    }

    if (isResume) {
      var fileInp = $("resume-file-input");
      var badge = $("resume-file-badge");
      var textInp = $("resume-text-input");

      fileInp.onchange = function () {
        var file = fileInp.files && fileInp.files[0];
        if (!file) return;
        if (file.size > 4 * 1024 * 1024) {
          toast("Resume file must be under 4 MB.");
          fileInp.value = "";
          return;
        }
        var lower = file.name.toLowerCase();
        if (lower.endsWith(".txt") || lower.endsWith(".md")) {
          var r1 = new FileReader();
          r1.onload = function () {
            textInp.value = String(r1.result || "");
            sessionResumePayload = { fileName: file.name, resumeText: textInp.value };
            badge.textContent = "✓ Loaded text from " + file.name;
          };
          r1.readAsText(file);
        } else {
          var r2 = new FileReader();
          r2.onload = function () {
            var resStr = String(r2.result || "");
            var base64 = resStr.indexOf(",") >= 0 ? resStr.split(",")[1] : resStr;
            sessionResumePayload = { fileName: file.name, fileBase64: base64 };
            badge.textContent = "✓ Attached " + file.name + " (will be parsed securely in memory)";
          };
          r2.readAsDataURL(file);
        }
      };

      $("btn-clear-resume").onclick = function () {
        fileInp.value = "";
        textInp.value = "";
        sessionResumePayload = null;
        badge.textContent = "Resume data cleared.";
      };
    }

    $("btn-cancel-config").onclick = function () {
      sessionResumePayload = null;
      renderInterviewDashboard("All Interviews");
    };
    $("btn-change-interviewer").onclick = function () {
      stopSpeechAndMic();
      renderInterviewerSelection(trackKey);
    };

    $("btn-launch-room").onclick = function () {
      activeTrackConfig.interviewType = $("cfg-interview-type") ? $("cfg-interview-type").value : inferInterviewTypeFromTrack(trackKey);
      activeTrackConfig.role = ($("cfg-role").value || track.role).trim();
      activeTrackConfig.company = $("cfg-company") ? $("cfg-company").value : "";
      activeTrackConfig.language = $("cfg-lang") ? $("cfg-lang").value : "JavaScript";
      activeTrackConfig.technology = ($("cfg-tech") ? $("cfg-tech").value : activeTrackConfig.language).trim();
      activeTrackConfig.topic = ($("cfg-topic") ? $("cfg-topic").value : "").trim();
      activeTrackConfig.gdFocus = $("cfg-gd-focus") ? $("cfg-gd-focus").value : "";
      activeTrackConfig.experience = $("cfg-exp").value;
      activeTrackConfig.difficulty = $("cfg-diff").value;
      activeTrackConfig.numQuestions = parseInt($("cfg-num").value, 10) || 4;
      activeTrackConfig.durationMinutes = parseInt($("cfg-dur").value, 10) || 15;
      activeTrackConfig.mode = $("cfg-mode").value;
      activeTrackConfig.autoPauseOnTabSwitch = Boolean($("cfg-tab-integrity") && $("cfg-tab-integrity").checked);
      activeTrackConfig.requestFullscreen = Boolean($("cfg-fullscreen-mode") && $("cfg-fullscreen-mode").checked);

      voiceReadEnabled = true;

      if (isResume) {
        var consentChecked = $("cfg-resume-consent") && $("cfg-resume-consent").checked;
        if (!consentChecked) {
          toast("Please check the privacy consent box before analyzing your resume.");
          return;
        }
        var pastedText = ($("resume-text-input").value || "").trim();
        if (!pastedText && (!sessionResumePayload || !sessionResumePayload.fileBase64)) {
          toast("Please upload a resume file or paste your resume text.");
          return;
        }
        prepareResumeAndCreateSession(pastedText, sessionResumePayload);
      } else {
        createConversationalSessionAndEnter({});
      }
    };

    addTilt();
  }

  function prepareResumeAndCreateSession(pastedText, filePayload) {
    var btn = $("btn-launch-room");
    var box = $("cfg-status-box");
    btn.disabled = true;
    btn.textContent = "Analyzing Resume Securely...";
    if (box) box.innerHTML = '<div class="followup-box">📄 Analyzing your skills and projects in memory...</div>';

    var body = {
      consent: true,
      role: activeTrackConfig.role,
      experience: activeTrackConfig.experience,
      difficulty: activeTrackConfig.difficulty,
      numQuestions: activeTrackConfig.numQuestions,
      interviewerPersonality: interviewerSettings.interviewerPersonality
    };
    if (pastedText) body.resumeText = pastedText;
    else if (filePayload) {
      body.fileName = filePayload.fileName;
      body.fileBase64 = filePayload.fileBase64;
    }

    fetch("/api/ai/resume-parse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
      .then(function (res) {
        btn.disabled = false;
        btn.textContent = "Enter Conversational AI Studio 🎙️";
        if (res.ok && res.data && res.data.success) {
          sessionExtractedMeta = {
            skills: res.data.skills || [],
            projects: res.data.projects || []
          };
          createConversationalSessionAndEnter({
            resumeSkills: res.data.skills || [],
            resumeProjects: res.data.projects || [],
            resumeSummary: pastedText ? pastedText.slice(0, 1200) : "",
            seededQuestions: res.data.questions || []
          });
        } else {
          // Graceful local extraction fallback if Gemini key is absent
          var words = (pastedText || "").slice(0, 1200);
          createConversationalSessionAndEnter({
            resumeSummary: words,
            seededQuestions: DATA.INTERVIEWS[activeTrackKey].questions || []
          });
        }
      })
      .catch(function () {
        btn.disabled = false;
        btn.textContent = "Enter Conversational AI Studio 🎙️";
        createConversationalSessionAndEnter({
          resumeSummary: (pastedText || "").slice(0, 1200),
          seededQuestions: DATA.INTERVIEWS[activeTrackKey].questions || []
        });
      });
  }

  var startingConversationalSession = false;

  function createConversationalSessionAndEnter(extraPayload) {
    if (startingConversationalSession) return;
    startingConversationalSession = true;
    var btn = $("btn-launch-room");
    var box = $("cfg-status-box");
    var track = DATA.INTERVIEWS[activeTrackKey] || {};
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Preparing Conversational Studio...";
    }
    if (box) box.innerHTML = '<div class="followup-box">🤖 Initializing real-time interviewer session...</div>';

    var seeded = (extraPayload && extraPayload.seededQuestions && extraPayload.seededQuestions.length)
      ? extraPayload.seededQuestions
      : (aiBackendStatus.geminiConfigured || aiBackendStatus.openaiConfigured ? [] : (track.questions || []));

    fetch("/api/interview/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        interviewType: activeTrackConfig.interviewType || inferInterviewTypeFromTrack(activeTrackKey),
        track: activeTrackKey,
        role: activeTrackConfig.role,
        technology: activeTrackConfig.technology,
        topic: activeTrackConfig.topic || activeTrackConfig.gdFocus,
        company: activeTrackConfig.company,
        language: activeTrackConfig.language,
        gdFocus: activeTrackConfig.gdFocus,
        experience: activeTrackConfig.experience,
        difficulty: activeTrackConfig.difficulty,
        numQuestions: activeTrackConfig.numQuestions,
        durationMinutes: activeTrackConfig.durationMinutes,
        mode: activeTrackConfig.mode,
        interviewerGender: interviewerSettings.interviewerGender,
        interviewerAvatarId: interviewerSettings.interviewerAvatarId,
        interviewerVoiceId: interviewerSettings.interviewerVoiceId,
        liveAvatarVoiceId: interviewerSettings.liveAvatarVoiceId,
        spokenLanguage: interviewerSettings.spokenLanguage,
        interviewerPersonality: interviewerSettings.interviewerPersonality,
        speakingSpeed: interviewerSettings.speakingSpeed,
        resumeSkills: (extraPayload && extraPayload.resumeSkills) || [],
        resumeProjects: (extraPayload && extraPayload.resumeProjects) || [],
        resumeSummary: (extraPayload && extraPayload.resumeSummary) || "",
        seededQuestions: seeded
      })
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
      .then(function (res) {
        startingConversationalSession = false;
        if (btn) {
          btn.disabled = false;
          btn.textContent = "Enter Conversational AI Studio 🎙️";
        }
        if (!res.ok || !res.data || !res.data.success) {
          var msg = (res.data && res.data.error) || "Could not initialize interview session.";
          if (box) box.innerHTML = '<div class="api-error-card"><b>⚠️ Session Setup Error</b><p>' + E(msg) + '</p></div>';
          toast(msg);
          return;
        }
        liveSession = res.data.sessionState;
        enterConversationalInterviewRoom(res.data.greetingText);
      })
      .catch(function () {
        startingConversationalSession = false;
        if (btn) {
          btn.disabled = false;
          btn.textContent = "Enter Conversational AI Studio 🎙️";
        }
        if (box) box.innerHTML = '<div class="api-error-card"><b>⚠️ Network Error</b><p>Could not reach the ASPIREX backend server.</p></div>';
      });
  }

  function cleanupConversationalInterview() {
    if (window.AspirexInterviewStudio && window.AspirexInterviewStudio.cleanup) {
      window.AspirexInterviewStudio.cleanup();
    }
    liveSession = null;
  }

  function enterConversationalInterviewRoom(openingText) {
    if (!liveSession || !window.AspirexInterviewStudio) {
      toast("Interview studio failed to load. Please refresh and try again.");
      return;
    }
    var track = DATA.INTERVIEWS[activeTrackKey] || {};
    window.AspirexInterviewStudio.enterRoom({
      session: liveSession,
      openingText: openingText || "",
      config: activeTrackConfig,
      interviewer: interviewerSettings,
      aiStatus: aiBackendStatus,
      track: track,
      handlers: {
        DATA: DATA,
        toast: toast,
        recommendResources: recommendCampusResources,
        onRecordSaved: function (record) {
          if (record && S.interviews) {
            var exists = S.interviews.some(function (x) { return x.id === record.id; });
            if (!exists) S.interviews.unshift(record);
          }
        },
        onBackToConfig: function () {
          renderInterviewConfiguration(activeTrackKey);
        },
        onBackToTracks: function () {
          renderInterviewDashboard("All Interviews");
        }
      }
    });
  }

  initInterviews();

  // ═══════════════════════════════════════════
  // 8. STUDENT DASHBOARD (Authenticated & Isolated)
  // ═══════════════════════════════════════════
  function dash() {
    var d = $("dc");
    if (!d) return;
    navb();

    if (!S.user) {
      showAuthGate();
      return;
    }

    var interviewsCount = (S.interviews || []).length;
    var testsCount = (S.testHistory || []).length;
    var sd = Object.keys(S.solved).length;

    var coursesHtml = S.enrolled.length
      ? S.enrolled.map(function (cTitle) {
        var course = (DATA.COURSES_DETAILED || []).find(function (item) {
          return item.id === cTitle || item.title === cTitle;
        });
        return (
          '<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;border-radius:10px;background:color-mix(in srgb,var(--bg) 60%,transparent);border:1px solid var(--bd);margin-bottom:8px">' +
          '<b>' + E(course ? course.title : cTitle) + '</b>' +
          '<span class="tech-tag" style="color:var(--ok);border-color:var(--ok)">Enrolled ✓</span>' +
          '</div>'
        );
      }).join("")
      : '<p style="color:var(--mut)">No courses enrolled yet. <a href="#courses" style="color:var(--b);font-weight:600">Browse Course Catalog ↗</a></p>';

    var testHistoryHtml = testsCount
      ? S.testHistory.slice(0, 4).map(function (t) {
        return (
          '<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;border-radius:10px;background:color-mix(in srgb,var(--bg) 60%,transparent);border:1px solid var(--bd);margin-bottom:8px">' +
          '<div>' +
          '<b>' + E(t.title) + '</b><br>' +
          '<small style="color:var(--mut)">' + E(t.date) + '</small>' +
          '</div>' +
          '<span style="font-weight:700;color:' + (t.percentage >= 70 ? "var(--ok)" : (t.percentage >= 50 ? "#ffb347" : "var(--bad)")) + '">' +
          t.percentage + "% (" + t.score + "/" + t.total + ")" +
          '</span>' +
          '</div>'
        );
      }).join("")
      : '<p style="color:var(--mut)">No mock tests taken yet. <a href="#mocktests" style="color:var(--b);font-weight:600">Take an Assessment ↗</a></p>';

    var interviewsList = S.interviews || [];
    var avgInterviewPct = interviewsCount
      ? Math.round(interviewsList.reduce(function (s, it) { return s + Number(it.percentage || 0); }, 0) / interviewsCount)
      : 0;
    var bestInterviewPct = interviewsCount
      ? Math.max.apply(null, interviewsList.map(function (it) { return Number(it.percentage || 0); }))
      : 0;
    var latestPred = interviewsCount && interviewsList[0]
      ? (interviewsList[0].predictions || (interviewsList[0].report && interviewsList[0].report.predictions))
      : null;

    var avgDim = function (fn) {
      if (!interviewsCount) return 0;
      var vals = interviewsList.map(fn).filter(function (v) { return Number.isFinite(v) && v > 0; });
      if (!vals.length) return 0;
      return Math.round((vals.reduce(function (a, b) { return a + b; }, 0) / vals.length) * 10);
    };
    var dashCats = [
      { label: "Technical Correctness", pct: avgDim(function (x) { return Number(x.technicalScore || 0); }) },
      { label: "Conceptual Understanding", pct: avgDim(function (x) { return Number(x.conceptualScore || x.technicalScore || 0); }) },
      { label: "Communication Clarity", pct: avgDim(function (x) { return Number(x.communicationScore || 0); }) },
      { label: "Relevance", pct: avgDim(function (x) { return Number(x.relevanceScore || 0); }) },
      { label: "Problem-Solving", pct: avgDim(function (x) { return Number(x.problemSolvingScore || 0); }) },
      { label: "Completeness", pct: avgDim(function (x) { return Number(x.completenessScore || x.clarityScore || 0); }) }
    ];

    var dashAnalyticsHtml = interviewsCount
      ? '<div class="dash-analytics-card card" style="grid-column:1 / -1">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px">' +
            '<div><h3 style="margin:0">📈 AI Interview Analytics &amp; Readiness Predictions</h3><small style="color:var(--mut)">Aggregated across ' + interviewsCount + ' completed session(s)</small></div>' +
            (latestPred ? '<span class="chip">Latest Prediction: ' + latestPred.hiringReadinessPct + '% · ' + E(latestPred.readinessVerdict) + '</span>' : '') +
          '</div>' +
          '<div class="score-metrics" style="margin-bottom:16px">' +
            '<div class="metric-box"><small>Average Score</small><div class="metric-val">' + avgInterviewPct + ' / 100</div></div>' +
            '<div class="metric-box"><small>Best Score</small><div class="metric-val" style="color:var(--ok)">' + bestInterviewPct + ' / 100</div></div>' +
            '<div class="metric-box"><small>Hiring Readiness</small><div class="metric-val" style="color:var(--a)">' + (latestPred ? latestPred.hiringReadinessPct + '%' : '-') + '</div></div>' +
            '<div class="metric-box"><small>Projected Next Score</small><div class="metric-val">' + (latestPred ? latestPred.projectedNextScore100 + ' / 100' : '-') + '</div></div>' +
          '</div>' +
          '<div class="dash-analytics-grid">' +
            '<div class="analytics-chart-card"><h4>Score Trajectory Across Sessions</h4><canvas id="dash-interview-trend-canvas" width="460" height="170" style="width:100%;height:170px"></canvas></div>' +
            '<div class="analytics-chart-card"><h4>Average 6-Category Skill Profile</h4>' +
              dashCats.map(function (c) {
                return '<div style="margin-bottom:8px"><div class="rubric-label"><span>' + E(c.label) + '</span><b>' + c.pct + '%</b></div><div class="rubric-bar"><i style="width:' + Math.min(100, c.pct) + '%"></i></div></div>';
              }).join("") +
            '</div>' +
          '</div>' +
        '</div>'
      : '';

    var interviewHistoryHtml = interviewsCount
      ? S.interviews.slice(0, 8).map(function (item, idx) {
        var pred = item.predictions || (item.report && item.report.predictions);
        return (
          '<div style="padding:12px 14px;border-radius:10px;background:color-mix(in srgb,var(--bg) 60%,transparent);border:1px solid var(--bd);margin-bottom:8px">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">' +
          '<div><b>' + E(item.track || item.role) + " · " + E(item.role || "") + '</b>' +
          (pred ? ' <span class="tech-tag" style="font-size:0.72rem;margin-left:6px">Readiness: ' + pred.hiringReadinessPct + '%</span>' : '') + '</div>' +
          '<div style="display:flex;align-items:center;gap:8px">' +
          '<span style="color:var(--b);font-weight:700">' + item.score + "/10 (" + item.percentage + "%)</span>" +
          (item.report ? '<button type="button" class="icon-btn btn-dash-view-report" data-idx="' + idx + '" style="font-size:0.78rem;padding:4px 10px">📊 View Analytics</button>' : '') +
          '</div>' +
          '</div>' +
          '<small style="color:var(--mut)">' + E(item.date) + " · " + E(item.difficulty || "Medium") + " · " + E(item.mode || "Text") + " · " + E(item.grade) + '</small>' +
          '</div>'
        );
      }).join("") +
      '<div id="dash-report-viewer" style="display:none;margin-top:16px"></div>'
      : '<p style="color:var(--mut)">No AI interviews taken yet. <a href="#mockinterview" style="color:var(--b);font-weight:600">Start an AI Mock Interview ↗</a></p>';

    d.innerHTML =
      '<div class="card" style="margin-bottom:24px">' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:12px">' +
      '<div style="display:flex;align-items:center;gap:16px">' +
      '<div class="ic" style="font-size:2rem;margin:0">👤</div>' +
      '<div>' +
      '<h3 style="margin:0">' + E(S.user.name) + '</h3>' +
      '<p style="color:var(--mut);margin:4px 0">' + E(S.user.email) + (S.user.college ? " · " + E(S.user.college) : "") + '</p>' +

      '</div>' +
      '</div>' +
      '<button class="btn g" id="lo" style="padding:8px 18px">Log Out</button>' +
      '</div>' +
      '</div>' +

      '<div class="grid" style="margin-bottom:24px">' +
      '<div class="card dash-stat-card" style="background:linear-gradient(135deg,#1e3a8a,#3b82f6);color:#fff"><p style="opacity:0.85">Enrolled Courses</p><p class="stat" style="color:#fff">' + S.enrolled.length + '</p></div>' +
      '<div class="card dash-stat-card" style="background:linear-gradient(135deg,#065f46,#10b981);color:#fff"><p style="opacity:0.85">Problems Solved</p><p class="stat" style="color:#fff">' + sd + '</p></div>' +
      '<div class="card dash-stat-card" style="background:linear-gradient(135deg,#4c1d95,#8b5cf6);color:#fff"><p style="opacity:0.85">Mock Tests Taken</p><p class="stat" style="color:#fff">' + testsCount + '</p></div>' +
      '<div class="card dash-stat-card" style="background:linear-gradient(135deg,#9a3412,#f97316);color:#fff"><p style="opacity:0.85">AI Interviews</p><p class="stat" style="color:#fff">' + interviewsCount + '</p></div>' +
      '</div>' +

      '<div class="card" style="margin-bottom:24px">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">' +
      '<div><h3 style="margin:0">Developer & Career Profiles</h3><p style="color:var(--mut);font-size:0.85rem;margin-top:4px">Connect your LinkedIn, GitHub, and coding profiles</p></div>' +
      '<button class="btn g" id="dash-edit-links-btn" type="button" style="padding:6px 14px;font-size:0.82rem">Edit Links</button>' +
      '</div>' +
      '<div id="dash-links-display" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px"></div>' +
      '<div id="dash-links-form" style="display:none;margin-top:14px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px">' +
      '<input id="inp-linkedin" type="url" placeholder="https://linkedin.com/in/your-profile" style="padding:8px 12px;border-radius:10px;border:1px solid var(--bdr,#cbd5e1)">' +
      '<input id="inp-github" type="url" placeholder="https://github.com/your-username" style="padding:8px 12px;border-radius:10px;border:1px solid var(--bdr,#cbd5e1)">' +
      '<input id="inp-portfolio" type="url" placeholder="https://leetcode.com/your-handle" style="padding:8px 12px;border-radius:10px;border:1px solid var(--bdr,#cbd5e1)">' +
      '<button class="btn" id="dash-save-links-btn" type="button" style="padding:8px 16px">Save Profiles</button>' +
      '</div>' +
      '</div>' +

      '<div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">' +
      dashAnalyticsHtml +
      '<div class="card"><h3>My Enrolled Courses</h3><div style="margin-top:14px">' + coursesHtml + '</div></div>' +
      '<div class="card"><h3>Recent Mock Test Results</h3><div style="margin-top:14px">' + testHistoryHtml + '</div></div>' +
      '<div class="card" style="grid-column:1 / -1"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px"><h3>Private AI Interview History</h3><a class="btn lb" href="#mockinterview">Go to AI Interview Hub ↗</a></div><div style="margin-top:14px">' + interviewHistoryHtml + '</div></div>' +
      '</div>';

    if (interviewsCount) {
      var trendCanvas = $("dash-interview-trend-canvas");
      if (trendCanvas && trendCanvas.getContext) {
        var ctx = trendCanvas.getContext("2d");
        var cw = trendCanvas.width;
        var ch = trendCanvas.height;
        var padL = 34, padR = 16, padT = 16, padB = 28;
        var pw = cw - padL - padR, ph = ch - padT - padB;
        ctx.clearRect(0, 0, cw, ch);
        var chronological = interviewsList.slice(0, 10).reverse();
        ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
        ctx.fillStyle = "#94a3b8";
        ctx.font = "600 10px sans-serif";
        ctx.textAlign = "right";
        [0, 50, 100].forEach(function (v) {
          var gy = padT + ph - (v / 100) * ph;
          ctx.beginPath(); ctx.moveTo(padL, gy); ctx.lineTo(cw - padR, gy); ctx.stroke();
          ctx.fillText(String(v), padL - 6, gy + 3);
        });
        var step = chronological.length > 1 ? pw / (chronological.length - 1) : pw / 2;
        var pts = chronological.map(function (it, i) {
          var p = Math.max(0, Math.min(100, Number(it.percentage || 0)));
          return { x: chronological.length > 1 ? padL + i * step : padL + pw / 2, y: padT + ph - (p / 100) * ph, label: "#" + (i + 1) + " (" + p + "%)" };
        });
        if (pts.length > 1) {
          ctx.beginPath();
          pts.forEach(function (p, idx) { if (idx === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
          ctx.strokeStyle = "#8b5cf6";
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
        ctx.textAlign = "center";
        pts.forEach(function (p) {
          ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = "#10b981"; ctx.fill();
          ctx.fillStyle = "#94a3b8"; ctx.fillText(p.label, p.x, ch - 8);
        });
      }

      d.querySelectorAll(".btn-dash-view-report").forEach(function (btn) {
        btn.onclick = function () {
          var item = interviewsList[Number(btn.dataset.idx)];
          var viewer = $("dash-report-viewer");
          if (!item || !item.report || !viewer || !window.AspirexInterviewStudio || !window.AspirexInterviewStudio.renderSavedReport) return;
          viewer.style.display = "block";
          viewer.innerHTML = '<div style="display:flex;justify-content:flex-end;margin-bottom:8px"><button type="button" class="btn g" id="btn-close-dash-report" style="padding:5px 12px;font-size:0.8rem">Close Report ✕</button></div><div id="dash-report-mount"></div>';
          window.AspirexInterviewStudio.renderSavedReport($("dash-report-mount"), item.report);
          var closeBtn = $("btn-close-dash-report");
          if (closeBtn) closeBtn.onclick = function () { viewer.style.display = "none"; viewer.innerHTML = ""; };
          viewer.scrollIntoView({ behavior: "smooth", block: "start" });
        };
      });
    }

    (function () {
      var storeKey = "aspirex_profile_links";
      var saved = {};
      try { saved = JSON.parse(localStorage.getItem(storeKey) || "{}"); } catch (e) {}
      var disp = $("dash-links-display");
      var form = $("dash-links-form");
      var editBtn = $("dash-edit-links-btn");
      var saveBtn = $("dash-save-links-btn");
      function renderLinks() {
        if (!disp) return;
        var items = [];
        if (saved.linkedin) items.push('<a class="btn lb" href="' + E(saved.linkedin) + '" target="_blank" rel="noopener noreferrer">🔗 LinkedIn ↗</a>');
        if (saved.github) items.push('<a class="btn lb" href="' + E(saved.github) + '" target="_blank" rel="noopener noreferrer">💻 GitHub ↗</a>');
        if (saved.portfolio) items.push('<a class="btn lb" href="' + E(saved.portfolio) + '" target="_blank" rel="noopener noreferrer">🧩 Coding / Portfolio ↗</a>');
        disp.innerHTML = items.length ? items.join("") : '<span style="color:var(--mut);font-size:0.88rem">No profiles added yet. Click <strong>Edit Links</strong> to add LinkedIn, GitHub, or LeetCode.</span>';
      }
      renderLinks();
      if (editBtn && form) {
        editBtn.onclick = function () {
          var showForm = form.style.display === "none";
          form.style.display = showForm ? "grid" : "none";
          if ($("inp-linkedin")) $("inp-linkedin").value = saved.linkedin || "";
          if ($("inp-github")) $("inp-github").value = saved.github || "";
          if ($("inp-portfolio")) $("inp-portfolio").value = saved.portfolio || "";
        };
      }
      if (saveBtn) {
        saveBtn.onclick = function () {
          saved = {
            linkedin: ($("inp-linkedin") ? $("inp-linkedin").value.trim() : ""),
            github: ($("inp-github") ? $("inp-github").value.trim() : ""),
            portfolio: ($("inp-portfolio") ? $("inp-portfolio").value.trim() : "")
          };
          try { localStorage.setItem(storeKey, JSON.stringify(saved)); } catch (e) {}
          form.style.display = "none";
          renderLinks();
          toast("Profile links saved!");
        };
      }
    })();

    $("lo").onclick = function () {
      var logoutButton = $("lo");
      logoutButton.disabled = true;
      fetch("/api/auth/logout", { method: "POST" })
        .then(function (response) {
          return response.json().then(function (data) {
            if (!response.ok || !data || !data.success) {
              throw new Error((data && data.error) || "Sign-out request failed.");
            }
          }, function () {
            throw new Error("The server returned an invalid sign-out response.");
          });
        })
        .then(function () {
          resetStateToGuest();
          navb();
          toast("Signed out securely.");
          // Replace history so back-button can't re-enter protected pages
          history.replaceState(null, "", "#home");
          location.hash = "home";
          show();
        })
        .catch(function (error) {
          logoutButton.disabled = false;
          toast(error && error.message ? error.message : "Could not sign out. Check your connection and try again.");
        });
    };

    addTilt();
    observeAll();
  }

  // ── Initial Router & Session Boot ─────────
  show();
  fetchAuthAndAiStatus();

  // ── Theme toggle ──────────────────────────
  document.documentElement.dataset.theme = "light";
  var themeBtn = document.getElementById("tg");
  if (themeBtn) {
    themeBtn.onclick = function () {
      var d = document.documentElement;
      var isDark = d.dataset.theme === "dark";
      d.dataset.theme = isDark ? "light" : "dark";
    };
  }
})();

// Mobile vertical drawer toggle
(function () {
  var btn = document.getElementById("mobile-nav-btn");
  var nav = document.getElementById("nav");
  if (!btn || !nav) return;
  btn.addEventListener("click", function () {
    var open = nav.classList.toggle("mobile-open");
    btn.setAttribute("aria-expanded", String(open));
  });
  nav.querySelectorAll("a").forEach(function (link) {
    link.addEventListener("click", function () {
      nav.classList.remove("mobile-open");
      btn.setAttribute("aria-expanded", "false");
    });
  });
})();

// Sync published Admin content into student DATA (add / update / remove).
(function () {
  "use strict";

  function apiUrl(path) {
    var base = (window.ASPIREX_API_BASE || "").replace(/\/$/, "");
    return base ? base + path : path;
  }

  function isAdminItem(item) { return !!(item && item.adminManaged === true); }

  function toDate(value) {
    var d = value ? new Date(value) : null;
    if (!d || isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
    return d.toISOString().slice(0, 10);
  }

  function mapCourse(c) {
    var skills = Array.isArray(c.skills) ? c.skills : [];
    return {
      id: c.id,
      title: c.title || "Untitled course",
      icon: c.icon || "📘",
      category: c.category || "General",
      duration: c.duration || "Self-paced",
      level: c.level || "Beginner",
      rating: c.rating || "",
      tech: skills,
      skills: skills.slice(),
      shortDesc: c.description || c.shortDesc || "",
      fullDesc: c.description || c.fullDesc || "",
      learnOutcomes: Array.isArray(c.learnOutcomes) ? c.learnOutcomes : [],
      prerequisites: Array.isArray(c.prerequisites) ? c.prerequisites : [],
      curriculum: Array.isArray(c.curriculum) ? c.curriculum : [],
      url: c.url || "",
      adminManaged: true
    };
  }

  function mapRoadmap(rm) {
    var stages = Array.isArray(rm.stages) ? rm.stages : [];
    return {
      role: rm.title || rm.role || "Roadmap",
      icon: rm.icon || "🗺️",
      level: rm.level || "Beginner to Advanced",
      duration: rm.duration || "",
      desc: rm.description || rm.desc || "",
      skills: Array.isArray(rm.skills) ? rm.skills : [],
      stages: stages.map(function (s) {
        return {
          title: s.title || "Level",
          timeframe: s.timeframe || "",
          desc: s.desc || s.description || "",
          topics: Array.isArray(s.topics) ? s.topics : [],
          url: s.url || ""
        };
      }),
      adminManaged: true
    };
  }

  function mapNote(n) {
    return {
      title: n.title || "Untitled note",
      type: n.type || "Handwritten",
      subject: n.category || n.subject || "General",
      date: toDate(n.createdAt || n.date),
      size: n.size || "",
      pages: n.pages || "",
      desc: n.description || n.desc || "",
      fileUrl: n.url || n.fileUrl || "",
      url: n.url || n.fileUrl || "#",
      adminManaged: true
    };
  }

  function mapRecording(r) {
    return {
      title: r.title || "Untitled recording",
      course: r.category || r.course || "General",
      subject: r.category || r.subject || "General",
      topic: r.title || r.topic || "",
      date: toDate(r.createdAt || r.date),
      duration: r.duration || "",
      desc: r.description || r.desc || "",
      link: r.url || r.link || "",
      adminManaged: true
    };
  }

  function applyContent(res) {
    if (!res || !res.success || typeof window.DATA !== "object" || !window.DATA) return false;
    var D = window.DATA;

    if (Array.isArray(D.COURSES_DETAILED)) {
      D.COURSES_DETAILED = D.COURSES_DETAILED.filter(function (x) { return !isAdminItem(x); });
      (Array.isArray(res.courses) ? res.courses : []).forEach(function (c) {
        D.COURSES_DETAILED.push(mapCourse(c));
      });
      D.COURSES = D.COURSES_DETAILED.map(function (c) {
        return [c.title, c.icon, c.duration, c.level, c.shortDesc];
      });
    }

    if (D.ROADMAPS && typeof D.ROADMAPS === "object") {
      Object.keys(D.ROADMAPS).forEach(function (k) {
        if (isAdminItem(D.ROADMAPS[k])) delete D.ROADMAPS[k];
      });
      (Array.isArray(res.roadmaps) ? res.roadmaps : []).forEach(function (rm) {
        var base = String(rm.title || rm.role || "Roadmap").trim() || "Roadmap";
        var key = base;
        if (D.ROADMAPS[key] && !isAdminItem(D.ROADMAPS[key])) key = base + " (Admin)";
        D.ROADMAPS[key] = mapRoadmap(rm);
      });
    }

    if (Array.isArray(D.NOTES)) {
      D.NOTES = D.NOTES.filter(function (x) { return !isAdminItem(x); });
      (Array.isArray(res.notes) ? res.notes : []).forEach(function (n) {
        D.NOTES.push(mapNote(n));
      });
    }

    if (Array.isArray(D.RECORDINGS)) {
      D.RECORDINGS = D.RECORDINGS.filter(function (x) { return !isAdminItem(x); });
      (Array.isArray(res.recordings) ? res.recordings : []).forEach(function (r) {
        D.RECORDINGS.push(mapRecording(r));
      });
    }

    return true;
  }

  function rerender() {
    var hash = String(location.hash || "#home");
    // Never disrupt an in-progress AI interview / recording room.
    if (/^#?(interviews|mockinterview)/i.test(hash)) return;
    try { window.dispatchEvent(new Event("hashchange")); } catch (e) {}
  }

  var inFlight = null;
  var refreshQueued = false;
  function syncPublicContent() {
    if (inFlight) { refreshQueued = true; return inFlight; }
    inFlight = fetch(apiUrl("/api/public/content"), { credentials: "include", cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (res) {
        if (applyContent(res)) rerender();
        return res;
      })
      .catch(function () { return null; })
      .then(function (res) {
        inFlight = null;
        if (refreshQueued) { refreshQueued = false; return syncPublicContent(); }
        return res;
      });
    return inFlight;
  }

  window.AspirexContent = { refresh: syncPublicContent };

  syncPublicContent();

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) syncPublicContent();
  });
  window.addEventListener("focus", syncPublicContent);
  window.addEventListener("aspirex:content-updated", syncPublicContent);
  window.addEventListener("storage", function (e) {
    if (e.key === "aspirex:content-updated") syncPublicContent();
  });
})();
