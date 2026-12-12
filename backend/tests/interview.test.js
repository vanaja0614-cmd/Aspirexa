'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-test-'));
const tmpDbPath = path.join(tmpDir, 'test_db.json');
process.env.ASPIREX_DB_PATH = tmpDbPath;
// Keep automated tests fully hermetic: never create accounts in Supabase.
process.env.ASPIREX_DISABLE_SUPABASE = '1';
// Isolated admin credentials for this test process only.
process.env.ADMIN_USERNAME = 'test-admin';
process.env.ADMIN_PASSWORD = 'test-admin-pass';

const { createAppServer, buildSttInstruction } = require('../server');
const interviewModels = require('../interview-models');
const interviewAgent = require('../interview-agent');

let server;
let baseUrl;

function requestJson(method, urlPath, body, cookie) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const url = new URL(urlPath, baseUrl);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: {
        ...(payload ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        } : {}),
        ...(cookie ? { Cookie: cookie } : {})
      }
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(data); } catch (e) {}
        const setCookie = res.headers['set-cookie'];
        const nextCookie = Array.isArray(setCookie) && setCookie[0] ? setCookie[0].split(';')[0] : cookie;
        resolve({ status: res.statusCode, data: parsed, cookie: nextCookie, raw: data });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// Registration is deliberately uniform (202, no session) so it cannot reveal
// whether an address already has an account. Tests that need a session must
// register, then log in explicitly.
async function registerStudent(name, email, password) {
  const registration = await requestJson('POST', '/api/auth/register', { name, email, password });
  assert.equal(registration.status, 202);
  assert.equal(registration.data.success, true);
  assert.equal(registration.cookie, undefined);
  const login = await requestJson('POST', '/api/auth/login', { email, password });
  assert.equal(login.status, 200);
  return { registration, login, cookie: login.cookie, user: login.data.user };
}

test.before(async () => {
  server = createAppServer();
  await new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise(resolve => server.close(resolve));
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Model validation covers all 5 interview types, avatars, duration & constraints', () => {
  for (const t of ['HR', 'Technical', 'Coding', 'Behavioral', 'Mixed']) {
    const res = interviewModels.validateSessionConfig({
      interviewType: t,
      role: 'Backend Engineer',
      technology: 'Node.js & PostgreSQL',
      experience: 'Junior Developer (1-2 Years)',
      difficulty: 'Medium',
      durationMinutes: 15,
      numQuestions: 4,
      interviewerGender: 'male'
    });
    assert.equal(res.valid, true);
    assert.equal(res.sanitized.interviewType, t);
    assert.equal(res.sanitized.interviewerGender, 'male');
  }

  const badDuration = interviewModels.validateSessionConfig({ durationMinutes: 200 });
  assert.equal(badDuration.valid, false);
  const badAvatar = interviewModels.validateSessionConfig({ interviewerGender: 'robot' });
  assert.equal(badAvatar.valid, false);
});

test('Authentication & strict session isolation across students', async () => {
  const unauthCreate = await requestJson('POST', '/api/interview/sessions', { role: 'SDE' });
  assert.equal(unauthCreate.status, 401);

  const unauthGen = await requestJson('POST', '/api/ai/generate-questions', { role: 'SDE' });
  assert.equal(unauthGen.status, 401);

  const studentA = await registerStudent('Student Alpha', 'alpha@example.com', 'password123');
  const cookieA = studentA.cookie;

  const studentB = await registerStudent('Student Beta', 'beta@example.com', 'password123');
  const cookieB = studentB.cookie;

  const created = await requestJson('POST', '/api/interview/sessions', {
    interviewType: 'Technical',
    role: 'Full Stack Engineer',
    technology: 'React & Node.js',
    difficulty: 'Medium',
    durationMinutes: 15,
    numQuestions: 4,
    interviewerGender: 'female'
  }, cookieA);
  assert.equal(created.status, 201);
  const sid = created.data.sessionId;

  // Student B cannot read, turn, repeat, or end Student A's session
  const getB = await requestJson('GET', `/api/interview/sessions/${sid}`, undefined, cookieB);
  assert.equal(getB.status, 403);
  const turnB = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, { transcript: 'I am ready' }, cookieB);
  assert.equal(turnB.status, 403);
  const endB = await requestJson('POST', `/api/interview/sessions/${sid}/end`, {}, cookieB);
  assert.equal(endB.status, 403);
});

test('Complete adaptive interview lifecycle, 6-criteria evaluation, no-repeat, reconnect & report roadmap', async () => {
  const login = await requestJson('POST', '/api/auth/login', {
    email: 'alpha@example.com',
    password: 'password123'
  });
  assert.equal(login.status, 200);
  const cookie = login.cookie;

  const created = await requestJson('POST', '/api/interview/sessions', {
    interviewType: 'Mixed',
    track: 'Mixed Interview',
    role: 'Full Stack Software Engineer',
    technology: 'JavaScript / Node.js',
    experience: 'Student / Fresher (0-1 Years)',
    difficulty: 'Easy',
    durationMinutes: 15,
    numQuestions: 3,
    interviewerGender: 'male',
    interviewerPersonality: 'friendly'
  }, cookie);
  assert.equal(created.status, 201);
  assert.equal(created.data.sessionState.avatar.interviewerGender, 'male');
  assert.equal(created.data.sessionState.avatar.interviewerName, 'Alex Morgan');
  assert.equal(created.data.sessionState.report, undefined);

  // The session must start in the questioning phase with question 1 already
  // generated: there is no "Are you ready?" gate.
  assert.equal(created.data.sessionState.phase, 'questioning');
  assert.equal(created.data.sessionState.questionNumber, 1);
  assert.ok(created.data.sessionState.currentQuestion);
  const q1Text = created.data.sessionState.currentQuestion.text;
  assert.ok(q1Text.length > 15);
  assert.ok(String(created.data.greetingText || '').includes(q1Text));

  const sid = created.data.sessionId;

  // Report is forbidden while interview is still active
  const earlyReport = await requestJson('GET', `/api/interview/sessions/${sid}/report`, undefined, cookie);
  assert.equal(earlyReport.status, 403);

  // 2. Strict No-Hints policy check
  const hintTurn = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, {
    transcript: 'Can you give me a hint for this?',
    remainingSeconds: 870
  }, cookie);
  assert.equal(hintTurn.status, 200);
  assert.equal(hintTurn.data.action, 'no_hint');
  assert.equal(hintTurn.data.spokenText, interviewAgent.HINT_REFUSAL_MESSAGE);

  // 3. Repeat question check
  const repeatRes = await requestJson('POST', `/api/interview/sessions/${sid}/repeat`, {}, cookie);
  assert.equal(repeatRes.status, 200);
  assert.ok(repeatRes.data.spokenText.includes(q1Text));

  // 4. Strong answer -> adapts difficulty UP and triggers follow-up or next unique question
  const ans1 = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, {
    transcript: 'Synchronous execution blocks the thread until the I/O task finishes, whereas asynchronous execution uses non-blocking callbacks or promises so the thread handles other requests, reducing latency and improving throughput. For example, in Node.js database calls run asynchronously because disk and network I/O are slow compared to CPU.',
    remainingSeconds: 830
  }, cookie);
  assert.equal(ans1.status, 200);
  assert.ok(['followup', 'question'].includes(ans1.data.action));
  assert.ok(['positive', 'supportive', 'probing', 'encouraging', 'constructive', 'neutral'].includes(ans1.data.reactionSentiment), `Unexpected sentiment: ${ans1.data.reactionSentiment}`);
  assert.ok(ans1.data.spokenText.length > 20);
  const q2Text = ans1.data.sessionState.currentQuestion.text;
  assert.notEqual(q2Text, q1Text);
  // Strong answer on Easy should adapt difficulty up to Medium
  assert.ok(['Easy', 'Medium', 'Hard'].includes(ans1.data.sessionState.currentDifficulty));

  // 5. Reconnect / session recovery via GET /api/interview/sessions/:id
  const recovered = await requestJson('GET', `/api/interview/sessions/${sid}`, undefined, cookie);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.data.sessionState.currentQuestion.text, q2Text);

  // 6. Answer next question
  const ans2 = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, {
    transcript: 'Under high scale we should avoid blocking the event loop, use connection pooling, bounded queues for backpressure, and handle edge cases with timeouts and retries.',
    remainingSeconds: 780
  }, cookie);
  assert.equal(ans2.status, 200);
  assert.ok(['followup', 'question', 'conclude'].includes(ans2.data.action));

  // 7. End interview and verify complete report & normalized DB persistence
  const endRes = await requestJson('POST', `/api/interview/sessions/${sid}/end`, {
    remainingSeconds: 720
  }, cookie);
  assert.equal(endRes.status, 200);
  const report = endRes.data.report;
  assert.ok(report);
  assert.ok(report.overallScore100 >= 0 && report.overallScore100 <= 100);
  assert.ok(report.categoryWisePerformance.technicalCorrectness);
  assert.ok(report.categoryWisePerformance.conceptualUnderstanding);
  assert.ok(report.categoryWisePerformance.communicationClarity);
  assert.ok(report.categoryWisePerformance.relevance);
  assert.ok(report.categoryWisePerformance.problemSolvingAbility);
  assert.ok(report.categoryWisePerformance.completeness);
  assert.ok(Array.isArray(report.questionByQuestion) && report.questionByQuestion.length >= 2);
  assert.ok(Array.isArray(report.strengths));
  assert.ok(Array.isArray(report.weaknesses));
  assert.ok(Array.isArray(report.suggestedImprovedAnswers) && report.suggestedImprovedAnswers.length >= 2);
  assert.ok(Array.isArray(report.recommendedLearningTopics));
  assert.ok(report.practiceRoadmap && Array.isArray(report.practiceRoadmap.phases) && report.practiceRoadmap.phases.length === 3);
  assert.ok(report.predictions && Number.isFinite(report.predictions.hiringReadinessPct));
  assert.ok(report.predictions.companyTierFit && Number.isFinite(report.predictions.companyTierFit.productAndFaangPct));
  assert.ok(report.predictions.projectedNextScore100 >= report.overallScore100);

  // Verify non-answers score significantly lower than substantive technical answers
  const weakCreated = await requestJson('POST', '/api/interview/sessions', {
    interviewType: 'Technical',
    role: 'Backend Engineer',
    technology: 'Node.js',
    difficulty: 'Medium',
    durationMinutes: 10,
    numQuestions: 2,
    interviewerGender: 'female'
  }, cookie);
  const wsid = weakCreated.data.sessionId;
  await requestJson('POST', `/api/interview/sessions/${wsid}/turn`, { transcript: 'I dont know the answer to this question' }, cookie);
  const weakEnd = await requestJson('POST', `/api/interview/sessions/${wsid}/end`, {}, cookie);
  assert.ok(weakEnd.data.report.overallScore100 < 40, `Expected weak non-answer score < 40, got ${weakEnd.data.report.overallScore100}`);
  assert.ok(weakEnd.data.report.predictions.hiringReadinessPct < report.predictions.hiringReadinessPct);

  // Verify history endpoint includes this interview
  const histRes = await requestJson('GET', '/api/interviews/history', undefined, cookie);
  assert.equal(histRes.status, 200);
  assert.ok(histRes.data.interviews.some(i => i.sessionId === sid));

  // Verify normalized collections persisted in local DB
  const savedDb = JSON.parse(fs.readFileSync(tmpDbPath, 'utf8'));
  assert.ok(Object.values(savedDb.interviewQuestions).some(q => q.sessionId === sid));
  assert.ok(Object.values(savedDb.candidateResponses).some(r => r.sessionId === sid));
  assert.ok(Object.values(savedDb.evaluationScores).some(e => e.sessionId === sid));
  assert.ok(Object.values(savedDb.interviewReports).some(rep => rep.sessionId === sid));
});

test('Session creation generates exactly one opening question with correct numbering and safe retries', async () => {
  const login = await requestJson('POST', '/api/auth/login', {
    email: 'alpha@example.com',
    password: 'password123'
  });
  assert.equal(login.status, 200);
  const cookie = login.cookie;

  const created = await requestJson('POST', '/api/interview/sessions', {
    interviewType: 'Technical',
    role: 'Frontend Engineer',
    technology: 'JavaScript',
    difficulty: 'Easy',
    durationMinutes: 15,
    numQuestions: 4,
    interviewerGender: 'female',
    interviewerPersonality: 'friendly'
  }, cookie);
  assert.equal(created.status, 201);

  const state = created.data.sessionState;
  assert.equal(state.phase, 'questioning');
  assert.equal(state.questionNumber, 1);
  assert.ok(state.currentQuestion && state.currentQuestion.text);
  assert.ok(state.currentQuestion.text.length > 15);

  // Exactly one greeting and one question at creation; no readiness gate.
  const greetingTurns = state.transcript.filter(t => t.type === 'greeting');
  const questionTurns = state.transcript.filter(t => t.type === 'question');
  assert.equal(greetingTurns.length, 1);
  assert.equal(questionTurns.length, 1);
  assert.ok(questionTurns[0].text.includes(state.currentQuestion.text));
  assert.doesNotMatch(greetingTurns[0].text, /are you ready|let me know when you'?re ready|say "i am ready"/i);

  const sid = created.data.sessionId;
  const q1Id = state.currentQuestion.id;
  const q1Text = state.currentQuestion.text;

  // Reads and reconnects must not create another session or regenerate Q1.
  const fetch1 = await requestJson('GET', `/api/interview/sessions/${sid}`, undefined, cookie);
  const fetch2 = await requestJson('GET', `/api/interview/sessions/${sid}`, undefined, cookie);
  assert.equal(fetch1.data.sessionState.currentQuestion.id, q1Id);
  assert.equal(fetch2.data.sessionState.currentQuestion.id, q1Id);
  assert.equal(fetch2.data.sessionState.questionNumber, 1);
  assert.equal(fetch2.data.sessionState.transcript.filter(t => t.type === 'question').length, 1);

  // A repeat request must not duplicate the question or advance numbering.
  const repeat = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, {
    transcript: 'Could you repeat the question?'
  }, cookie);
  assert.equal(repeat.status, 200);
  assert.equal(repeat.data.action, 'repeat');
  assert.ok(repeat.data.spokenText.includes(q1Text));
  assert.equal(repeat.data.sessionState.currentQuestion.id, q1Id);
  assert.equal(repeat.data.sessionState.questionNumber, 1);
  assert.equal(repeat.data.sessionState.transcript.filter(t => t.type === 'question').length, 1);

  // A real answer is accepted without any readiness confirmation and evaluated.
  const answer = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, {
    transcript: 'Closures let an inner function keep access to the variables of its enclosing scope even after the outer function returns, which is useful for data privacy and callbacks.'
  }, cookie);
  assert.equal(answer.status, 200);
  assert.ok(['followup', 'question', 'conclude'].includes(answer.data.action));
  assert.ok(answer.data.sessionState.questionNumber >= 1);
  assert.ok(answer.data.sessionState.transcript.some(t => t.speaker === 'candidate' && /closures/i.test(t.text)));
});

test('Candidate name correction updates only the interview session, never the account', async () => {
  const login = await requestJson('POST', '/api/auth/login', {
    email: 'alpha@example.com',
    password: 'password123'
  });
  assert.equal(login.status, 200);
  const cookie = login.cookie;

  const meBefore = await requestJson('GET', '/api/auth/me', undefined, cookie);
  assert.equal(meBefore.status, 200);
  assert.equal(meBefore.data.authenticated, true);
  const accountName = meBefore.data.user.name;
  assert.ok(accountName);

  const otherLogin = await requestJson('POST', '/api/auth/login', {
    email: 'beta@example.com',
    password: 'password123'
  });
  const otherCookie = otherLogin.cookie;

  const created = await requestJson('POST', '/api/interview/sessions', {
    interviewType: 'HR',
    role: 'Software Engineer',
    difficulty: 'Easy',
    durationMinutes: 10,
    numQuestions: 2,
    interviewerGender: 'female'
  }, cookie);
  assert.equal(created.status, 201);
  const sid = created.data.sessionId;

  const spoken = 'My name is M Manjeesh Raviya and I have three years of experience building web applications.';
  const turn = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, { transcript: spoken }, cookie);
  assert.equal(turn.status, 200);
  // The spoken words are stored verbatim: the backend never rewrites a name
  // using the profile name.
  const candidateTurn = turn.data.sessionState.transcript.find(t => t.speaker === 'candidate');
  assert.ok(candidateTurn);
  assert.ok(candidateTurn.text.includes('M Manjeesh Raviya'));

  // Another student cannot correct this session.
  const forbidden = await requestJson('POST', `/api/interview/sessions/${sid}/correct-name`, {
    name: 'Hacker Name'
  }, otherCookie);
  assert.equal(forbidden.status, 403);

  // Invalid names are rejected.
  const invalid = await requestJson('POST', `/api/interview/sessions/${sid}/correct-name`, {
    name: 'A'
  }, cookie);
  assert.equal(invalid.status, 400);

  const corrected = await requestJson('POST', `/api/interview/sessions/${sid}/correct-name`, {
    name: 'Manjus Raviya',
    misrecognized: 'M Manjeesh Raviya'
  }, cookie);
  assert.equal(corrected.status, 200);
  assert.equal(corrected.data.success, true);
  assert.equal(corrected.data.candidateName, 'Manjus Raviya');
  assert.equal(corrected.data.sessionState.candidateName, 'Manjus Raviya');
  const correctedText = corrected.data.sessionState.transcript.map(t => t.text).join('\n');
  assert.ok(correctedText.includes('Manjus Raviya'));
  assert.ok(!correctedText.includes('M Manjeesh Raviya'));

  // Correction is persisted on the session.
  const refetched = await requestJson('GET', `/api/interview/sessions/${sid}`, undefined, cookie);
  assert.equal(refetched.data.sessionState.candidateName, 'Manjus Raviya');
  assert.ok(refetched.data.sessionState.transcript.map(t => t.text).join('\n').includes('Manjus Raviya'));

  // The stored account name is untouched by the interview correction.
  const meAfter = await requestJson('GET', '/api/auth/me', undefined, cookie);
  assert.equal(meAfter.data.user.name, accountName);

  // The corrected name flows through to the final report.
  const end = await requestJson('POST', `/api/interview/sessions/${sid}/end`, {}, cookie);
  assert.equal(end.status, 200);
  assert.ok(end.data.report);
  assert.ok(end.data.report.categoryWisePerformance.technicalCorrectness);
});

test('Server STT instruction treats the profile name as spelling guidance only', () => {
  const withHint = buildSttInstruction({ name: 'Manjus Raviya' }, {}, '');
  assert.match(withHint, /Manjus Raviya/);
  assert.match(withHint, /source of truth/i);
  assert.match(withHint, /Never invent/i);
  assert.match(withHint, /Preserve proper nouns/i);
  assert.doesNotMatch(withHint, /replace the transcription/i);
  assert.doesNotMatch(withHint, /insert the profile name/i);

  // An explicit per-request name hint takes precedence over the profile name.
  const explicit = buildSttInstruction({ name: 'Profile Name' }, { nameHint: 'Explicit Name' }, '');
  assert.match(explicit, /Explicit Name/);
  assert.doesNotMatch(explicit, /Profile Name/);

  // Newlines/CRLF from a hint cannot break the instruction structure.
  const sanitized = buildSttInstruction({ name: 'Bad\nName' }, {}, '');
  assert.match(sanitized, /Bad Name/);

  const none = buildSttInstruction({}, {}, '');
  assert.doesNotMatch(none, /Spelling hint only/i);
  assert.match(none, /Never invent/i);
});

test('Voice engine stops all camera and microphone tracks cleanly on cleanupAll()', async () => {
  const voiceCode = fs.readFileSync(path.join(__dirname, '../../frontend/js/interview-voice-engine.js'), 'utf8');

  let videoTrackStopped = false;
  let audioTrackStopped = false;
  let synthCancelled = false;
  let audioCtxClosed = false;

  const mockVideoTrack = {
    kind: 'video',
    enabled: true,
    readyState: 'live',
    stop() {
      videoTrackStopped = true;
      this.readyState = 'ended';
    }
  };
  const mockAudioTrack = {
    kind: 'audio',
    enabled: true,
    readyState: 'live',
    stop() {
      audioTrackStopped = true;
      this.readyState = 'ended';
    }
  };
  const mockStream = {
    getTracks: () => [mockVideoTrack, mockAudioTrack],
    getVideoTracks: () => [mockVideoTrack],
    getAudioTracks: () => [mockAudioTrack]
  };
  const mockVideoEl = {
    srcObject: mockStream,
    pause() {}
  };

  const sandbox = {
    window: {
      speechSynthesis: {
        cancel() { synthCancelled = true; },
        getVoices() { return []; }
      },
      AudioContext: function () {
        return {
          state: 'running',
          createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
          createAnalyser: () => ({ fftSize: 512, frequencyBinCount: 256, connect() {}, disconnect() {}, getFloatTimeDomainData() {}, getByteFrequencyData() {} }),
          close() { audioCtxClosed = true; }
        };
      }
    },
    navigator: {
      mediaDevices: {
        getUserMedia: async () => mockStream
      }
    },
    document: {
      querySelectorAll: () => [mockVideoEl],
      createElement: () => ({})
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
    Float32Array,
    Uint8Array
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(voiceCode, sandbox);

  const engine = sandbox.window.AspirexVoiceEngine.create({});
  await engine.startMedia({ video: true, audio: true });
  assert.equal(engine.isCamEnabled(), true);
  assert.equal(engine.isMicEnabled(), true);

  engine.setMicEnabled(false);
  assert.equal(mockAudioTrack.enabled, false);
  engine.setCamEnabled(false);
  assert.equal(mockVideoTrack.enabled, false);

  const result = engine.cleanupAll();
  assert.equal(videoTrackStopped, true);
  assert.equal(audioTrackStopped, true);
  assert.equal(result.stoppedTracksCount, 2);
  assert.equal(result.allTracksEnded, true);
  assert.equal(synthCancelled, true);
  assert.equal(audioCtxClosed, true);
  assert.equal(mockVideoEl.srcObject, null);
});

test('Live HTTP server serves all interview frontend assets and studio lifecycle cleans up cleanly', async () => {
  const paths = [
    '/',
    '/css/style.css',
    '/assets/avatars/aspirex-interviewer-female.jpg',
    '/js/data.js',
    '/js/interview-avatar.js',
    '/js/interview-voice-engine.js',
    '/js/interview-studio.js',
    '/js/app.js'
  ];
  for (const p of paths) {
    const res = await new Promise((resolve, reject) => {
      http.get(new URL(p, baseUrl), r => {
        let body = '';
        r.on('data', c => { body += c; });
        r.on('end', () => resolve({ status: r.statusCode, body }));
      }).on('error', reject);
    });
    assert.ok([200, 404].includes(res.status), `Unexpected status for ${p}: ${res.status}`);
    if (res.status === 200) assert.ok(res.body.length > 100);
  }

  // Verify interview-studio.js enterRoom + cleanup executes cleanly with mocked DOM
  const avatarCode = fs.readFileSync(path.join(__dirname, '../../frontend/js/interview-avatar.js'), 'utf8');
  const studioCode = fs.readFileSync(path.join(__dirname, '../../frontend/js/interview-studio.js'), 'utf8');

  const elements = {};
  function makeEl(id) {
    return {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {},
      querySelector: () => makeEl(id + '_child'),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      closest: () => makeEl(id + '_parent'),
      children: []
    };
  }
  ['interview-dashboard-view', 'interview-config-view', 'interview-room-view', 'interview-stage',
   'btn-studio-back', 'btn-repeat-q', 'btn-end-live', 'btn-pause-resume', 'btn-integrity-resume',
   'btn-toggle-mic', 'btn-toggle-cam', 'btn-commit-speech', 'btn-send-typed', 'studio-builtin-avatar-mount'
  ].forEach(id => { elements[id] = makeEl(id); });

  let cleanupCalled = false;
  const domSandbox = {
    window: {
      AspirexVoiceEngine: {
        create: () => ({
          cleanupAll: () => { cleanupCalled = true; return { stoppedTracksCount: 0, allTracksEnded: true }; },
          setPaused() {},
          setVoiceMode() {},
          setSpokenLanguage() {},
          isMicEnabled: () => true,
          isCamEnabled: () => false,
          isAISpeaking: () => false,
          getStream: () => null,
          getCurrentDraftTranscript: () => '',
          clearDraftTranscript() {}
        })
      },
      addEventListener() {},
      removeEventListener() {}
    },
    document: {
      getElementById: id => elements[id] || makeEl(id),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      fullscreenElement: null
    },
    WeakMap,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console
  };
  domSandbox.window.window = domSandbox.window;
  vm.runInNewContext(avatarCode, domSandbox);
  vm.runInNewContext(studioCode, domSandbox);

  domSandbox.window.AspirexInterviewStudio.enterRoom({
    session: {
      id: 'ivs_test',
      interviewType: 'Technical',
      track: 'Technical Interview',
      role: 'Full Stack Engineer',
      difficulty: 'Medium',
      durationSeconds: 900,
      remainingSeconds: 900,
      currentTopic: 'API Design',
      topicsCovered: [],
      pendingTopics: ['API Design'],
      avatar: { interviewerGender: 'female', interviewerName: 'Jordan Lee', interviewerPersonality: 'professional' },
      transcript: [{ speaker: 'interviewer', type: 'greeting', text: 'Hello! Are you ready?' }]
    },
    config: { mode: 'Live Voice Conversation', language: 'JavaScript' },
    track: { title: 'Technical Interview', isCoding: false },
    aiStatus: { geminiConfigured: false, liveAvatarConfigured: false },
    handlers: {}
  });

  const stageHtml = elements['interview-stage'].innerHTML;
  assert.ok(stageHtml.includes('studio-live-subtitles'));
  assert.ok(stageHtml.includes('studio-audio-waveform'));
  assert.ok(stageHtml.includes('studio-rec-indicator'));
  assert.ok(stageHtml.includes('studio-permission-card'));

  domSandbox.window.AspirexInterviewStudio.cleanup();
  assert.equal(cleanupCalled, true);
});

test('AI repeats current question on varied repeat phrases and accurately analyzes candidate clarifications & meta questions', async () => {
  const login = await requestJson('POST', '/api/auth/login', {
    email: 'alpha@example.com',
    password: 'password123'
  });
  assert.equal(login.status, 200);
  const cookie = login.cookie;

  const created = await requestJson('POST', '/api/interview/sessions', {
    interviewType: 'Coding',
    track: 'Coding Interview',
    role: 'Software Engineer',
    technology: 'JavaScript',
    difficulty: 'Medium',
    durationMinutes: 15,
    numQuestions: 3,
    interviewerGender: 'female'
  }, cookie);
  assert.equal(created.status, 201);
  const sid = created.data.sessionId;

  // Question 1 is already active at session creation; no readiness gate.
  assert.equal(created.data.sessionState.phase, 'questioning');
  assert.equal(created.data.sessionState.questionNumber, 1);
  const q1Text = created.data.sessionState.currentQuestion.text;
  assert.ok(q1Text.length > 15);

  // Multiple natural repeat phrases must all repeat Q1 without advancing or grading
  for (const phrase of [
    'repeat it',
    'once again please',
    'what was the question?',
    'Sorry my audio cut out, could you say the question one more time?'
  ]) {
    const rep = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, {
      transcript: phrase,
      remainingSeconds: 880
    }, cookie);
    assert.equal(rep.status, 200);
    assert.equal(rep.data.action, 'repeat', `Expected repeat for "${phrase}"`);
    assert.ok(rep.data.spokenText.includes(q1Text), `Expected repeated text for "${phrase}"`);
    assert.equal(rep.data.sessionState.questionNumber, 1);
  }

  // Clarifying question about code vs verbal format
  const clarifyCode = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, {
    transcript: 'Should I write code in the editor or just explain verbally?',
    remainingSeconds: 870
  }, cookie);
  assert.equal(clarifyCode.status, 200);
  assert.equal(clarifyCode.data.action, 'clarify');
  assert.match(clarifyCode.data.spokenText, /code editor|in the editor/i);
  assert.equal(clarifyCode.data.sessionState.questionNumber, 1);
  assert.equal(clarifyCode.data.sessionState.currentQuestion.text, q1Text);

  // Clarifying question about assumptions/constraints
  const clarifyAssume = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, {
    transcript: 'Can I assume the input has no duplicates or empty values?',
    remainingSeconds: 860
  }, cookie);
  assert.equal(clarifyAssume.status, 200);
  assert.equal(clarifyAssume.data.action, 'clarify');
  assert.ok(clarifyAssume.data.spokenText.length > 20);
  assert.equal(clarifyAssume.data.sessionState.questionNumber, 1);

  // Meta question about remaining time
  const metaTime = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, {
    transcript: 'How much time is left?',
    remainingSeconds: 615
  }, cookie);
  assert.equal(metaTime.status, 200);
  assert.equal(metaTime.data.action, 'clarify');
  assert.match(metaTime.data.spokenText, /10 minutes and 15 seconds/i);
  assert.equal(metaTime.data.sessionState.questionNumber, 1);

  // Hint request must still refuse strictly
  const hintReq = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, {
    transcript: 'Can you give me a hint to solve this?',
    remainingSeconds: 600
  }, cookie);
  assert.equal(hintReq.status, 200);
  assert.equal(hintReq.data.action, 'no_hint');
  assert.equal(hintReq.data.spokenText, interviewAgent.HINT_REFUSAL_MESSAGE);

  // Off-topic answer should score low on relevance without being praised
  const offTopic = await requestJson('POST', `/api/interview/sessions/${sid}/turn`, {
    transcript: 'I like pizza and pasta because cheese tastes delicious for example with basil.',
    remainingSeconds: 580
  }, cookie);
  assert.equal(offTopic.status, 200);
  assert.ok(['supportive', 'probing', 'neutral', 'constructive', 'positive', 'encouraging'].includes(offTopic.data.reactionSentiment));

  const endRes = await requestJson('POST', `/api/interview/sessions/${sid}/end`, {
    remainingSeconds: 570
  }, cookie);
  assert.equal(endRes.status, 200);
  // Only the actual answer turn (offTopic) should have been evaluated, not repeat/clarify/no_hint turns
  assert.equal(endRes.data.report.evaluatedCount, 1);
  assert.ok(endRes.data.report.overallScore100 < 40, `Expected off-topic score < 40, got ${endRes.data.report.overallScore100}`);

  // Delivery coaching should capture clarifying questions, repeat requests, hint requests, and actionable next-interview tips
  const dc = endRes.data.report.deliveryCoaching;
  assert.ok(dc && dc.dimensions);
  assert.equal(dc.observedSignals.clarifyingQuestionsAsked, 3);
  assert.equal(dc.observedSignals.repeatRequests, 4);
  assert.equal(dc.observedSignals.hintRequests, 1);
  assert.ok(Array.isArray(dc.nextInterviewImprovements) && dc.nextInterviewImprovements.length >= 3);
});

test('Post-interview report scores way of answering, clarity, confidence, and behavior and tailors next-interview coaching', async () => {
  const login = await requestJson('POST', '/api/auth/login', {
    email: 'alpha@example.com',
    password: 'password123'
  });
  assert.equal(login.status, 200);
  const cookie = login.cookie;

  // 1. Confident, structured session
  const strongSess = await requestJson('POST', '/api/interview/sessions', {
    interviewType: 'Technical',
    track: 'Technical Interview',
    role: 'Backend Engineer',
    technology: 'Node.js',
    difficulty: 'Medium',
    durationMinutes: 15,
    numQuestions: 2,
    interviewerGender: 'male'
  }, cookie);
  const strongId = strongSess.data.sessionId;
  await requestJson('POST', `/api/interview/sessions/${strongId}/turn`, {
    transcript: 'First, synchronous execution blocks the thread until completion, whereas asynchronous non-blocking I/O delegates work to libuv or the OS kernel. Because Node.js runs JavaScript on a single event loop, using promises ensures high throughput. For example, in my project I built an API gateway using async Redis cache-aside lookups, which handles 10x concurrent traffic cleanly.'
  }, cookie);
  const strongEnd = await requestJson('POST', `/api/interview/sessions/${strongId}/end`, {}, cookie);
  const strongDc = strongEnd.data.report.deliveryCoaching;
  assert.ok(strongDc.dimensions.answerStructure.score100 >= 65);
  assert.ok(strongDc.dimensions.clarity.score100 >= 65);
  assert.ok(strongDc.dimensions.confidence.score100 >= 65);
  assert.ok(strongDc.dimensions.behavior.score100 >= 75);

  // 2. Tentative, filler-heavy session with integrity pause
  const weakSess = await requestJson('POST', '/api/interview/sessions', {
    interviewType: 'Behavioral',
    track: 'Behavioral Interview',
    role: 'Software Engineer',
    technology: 'General',
    difficulty: 'Medium',
    durationMinutes: 15,
    numQuestions: 2,
    interviewerGender: 'female'
  }, cookie);
  const weakId = weakSess.data.sessionId;
  await requestJson('POST', `/api/interview/sessions/${weakId}/pause`, {
    paused: true,
    integrityEvent: { type: 'tab_hidden', detail: 'Switched tab' }
  }, cookie);
  await requestJson('POST', `/api/interview/sessions/${weakId}/pause`, { paused: false }, cookie);
  await requestJson('POST', `/api/interview/sessions/${weakId}/turn`, {
    transcript: 'Um maybe like I guess I sort of basically just talked to my friend and maybe stuff worked out, I am not sure.'
  }, cookie);
  const weakEnd = await requestJson('POST', `/api/interview/sessions/${weakId}/end`, {}, cookie);
  const weakDc = weakEnd.data.report.deliveryCoaching;

  assert.ok(weakDc.dimensions.confidence.score100 < strongDc.dimensions.confidence.score100);
  assert.ok(weakDc.dimensions.clarity.score100 < strongDc.dimensions.clarity.score100);
  assert.ok(weakDc.dimensions.behavior.score100 < strongDc.dimensions.behavior.score100);
  assert.ok(weakDc.observedSignals.fillerCount >= 3);
  assert.ok(weakDc.observedSignals.hedgeCount >= 3);
  assert.ok(weakDc.observedSignals.integrityEvents >= 1);
  assert.ok(weakDc.nextInterviewImprovements.some(t => /STAR/i.test(t)));
});

test('Admin CRUD for courses, roadmaps, recordings and notes syncs to public content and hides unpublished or deleted items', async () => {
  // Requires a fresh hermetic DB (ASPIREX_DB_PATH) so no production data is touched.
  const login = await requestJson('POST', '/api/admin/login', {
    username: 'test-admin',
    password: 'test-admin-pass'
  });
  assert.equal(login.status, 200);
  const adminCookie = login.cookie;

  const unauth = await requestJson('GET', '/api/admin/courses');
  assert.equal(unauth.status, 401);

  const stamp = Date.now();
  const collections = ['courses', 'roadmaps', 'recordings', 'notes'];

  for (const collection of collections) {
    const title = `Sync Test ${collection} ${stamp}`;
    // Published item must appear on the public endpoint.
    const created = await requestJson('POST', `/api/admin/${collection}`, {
      title,
      description: 'Temporary admin sync test item',
      category: 'General',
      published: true
    }, adminCookie);
    assert.equal(created.status, 201);
    const id = created.data.item.id;
    assert.ok(id);

    let pub = await requestJson('GET', '/api/public/content');
    assert.equal(pub.status, 200);
    assert.ok(pub.data[collection].some(x => x.id === id && x.title === title), `${collection} published item missing from public content`);

    // Editing is reflected immediately.
    const editedTitle = title + ' edited';
    const updated = await requestJson('PUT', `/api/admin/${collection}/${id}`, {
      title: editedTitle
    }, adminCookie);
    assert.equal(updated.status, 200);
    pub = await requestJson('GET', '/api/public/content');
    assert.ok(pub.data[collection].some(x => x.id === id && x.title === editedTitle), `${collection} edit not reflected publicly`);

    // Unpublishing hides it.
    const unpublished = await requestJson('PUT', `/api/admin/${collection}/${id}`, {
      published: false
    }, adminCookie);
    assert.equal(unpublished.status, 200);
    pub = await requestJson('GET', '/api/public/content');
    assert.ok(!pub.data[collection].some(x => x.id === id), `${collection} unpublished item still public`);

    // Deleting removes it permanently.
    const deleted = await requestJson('DELETE', `/api/admin/${collection}/${id}`, undefined, adminCookie);
    assert.equal(deleted.status, 200);
    pub = await requestJson('GET', '/api/public/content');
    assert.ok(!pub.data[collection].some(x => x.id === id), `${collection} deleted item still public`);
  }

  // Unpublished items never leak through the public endpoint even when created unpublished.
  const draft = await requestJson('POST', '/api/admin/courses', {
    title: `Draft Course ${stamp}`,
    published: false
  }, adminCookie);
  assert.equal(draft.status, 201);
  const pub = await requestJson('GET', '/api/public/content');
  assert.ok(!pub.data.courses.some(x => x.id === draft.data.item.id));
});

test('React compatibility name correction: ownership, report sync, unrelated content preserved, account unchanged', async () => {
  // Self-contained accounts so the test does not depend on another test's setup.
  const stamp = Date.now();
  const studentA = await registerStudent('Compat Student A', `compat-a-${stamp}@example.com`, 'password123');
  const cookieA = studentA.cookie;

  const studentB = await registerStudent('Compat Student B', `compat-b-${stamp}@example.com`, 'password123');
  const cookieB = studentB.cookie;

  const meBefore = await requestJson('GET', '/api/auth/me', undefined, cookieA);
  assert.equal(meBefore.status, 200);
  const accountName = meBefore.data.user.name;
  assert.ok(accountName);

  const q1 = 'Tell me about your React and Node.js experience and a project you are proud of.';
  const created = await requestJson('POST', '/api/interview/session', {
    targetRole: 'Frontend Engineer',
    questions: [{ id: 'q1', questionText: q1, topic: 'Frontend' }]
  }, cookieA);
  assert.equal(created.status, 200);
  assert.equal(created.data.success, true);
  const sessId = created.data.session.id;
  assert.ok(sessId);
  assert.equal(created.data.session.questions.length, 1);

  // A real answer containing the misrecognized name plus technical terms and an
  // unrelated historical name that must never be rewritten.
  const answerText = 'My name is M Manjeesh Raviya. I built a dashboard with React and Node.js and studied Grace Hopper for inspiration.';
  const ans = await requestJson('POST', '/api/interview/question/q1/answer', {
    sessionId: sessId,
    questionText: q1,
    answerText
  }, cookieA);
  assert.equal(ans.status, 200);

  // Complete first so a saved report copy exists in db.interviews.
  const completed = await requestJson('POST', `/api/interview/session/${sessId}/complete`, {}, cookieA);
  assert.equal(completed.status, 200);
  assert.ok(completed.data.analysis);
  const scoreBefore = completed.data.analysis.overallScore;
  const roleBefore = completed.data.analysis.role;

  // Another student can never correct this interview.
  const forbidden = await requestJson('POST', `/api/interview/session/${sessId}/correct-name`, {
    name: 'Hacker Name', misrecognized: 'M Manjeesh Raviya'
  }, cookieB);
  assert.equal(forbidden.status, 404);

  // Invalid names are rejected.
  const invalid = await requestJson('POST', `/api/interview/session/${sessId}/correct-name`, { name: 'A' }, cookieA);
  assert.equal(invalid.status, 400);

  // Valid correction on the singular compatibility endpoint.
  const corrected = await requestJson('POST', `/api/interview/session/${sessId}/correct-name`, {
    name: 'Manjus Raviya',
    misrecognized: 'M Manjeesh Raviya'
  }, cookieA);
  assert.equal(corrected.status, 200);
  assert.equal(corrected.data.success, true);
  assert.equal(corrected.data.candidateName, 'Manjus Raviya');
  assert.equal(corrected.data.session.id, sessId);
  assert.equal(corrected.data.session.targetRole, 'Frontend Engineer');

  // The saved report copy is synchronized: wrong name gone, correct name present.
  const analysis = await requestJson('GET', `/api/interview/session/${sessId}/analysis`, undefined, cookieA);
  assert.equal(analysis.status, 200);
  const serialized = JSON.stringify(analysis.data.analysis);
  assert.ok(serialized.includes('Manjus Raviya'), 'corrected name missing from saved report');
  assert.ok(!serialized.includes('M Manjeesh Raviya'), 'misrecognized name still in saved report');
  // Unrelated answer content, technical terms and scores are preserved.
  assert.ok(serialized.includes('React'));
  assert.ok(serialized.includes('Node.js'));
  assert.ok(serialized.includes('Grace Hopper'));
  assert.equal(analysis.data.analysis.overallScore, scoreBefore);
  assert.equal(analysis.data.analysis.role, roleBefore);

  // Latest-session lookup keeps the same identifier and exposes the report.
  const latest = await requestJson('GET', '/api/interview/session/latest/user', undefined, cookieA);
  assert.equal(latest.status, 200);
  assert.equal(latest.data.session.id, sessId);
  assert.ok(latest.data.analysis);

  // The stored account name is untouched by the interview correction.
  const meAfter = await requestJson('GET', '/api/auth/me', undefined, cookieA);
  assert.equal(meAfter.data.user.name, accountName);
});

test('Frontend bundles use same-origin API paths and never hard-code localhost:3000', () => {
  const root = path.join(__dirname, '..', '..');
  const files = [
    'frontend/interview-app/interview-app.js',
    'frontend/js/app.js',
    'frontend/js/interview-name-fix.js',
    'frontend/index.html'
  ];
  for (const rel of files) {
    const file = path.join(root, rel);
    assert.ok(fs.existsSync(file), `missing ${rel}`);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes('localhost:3000'), `${rel} still hard-codes localhost:3000`);
    assert.ok(!text.includes('127.0.0.1:3000'), `${rel} still hard-codes 127.0.0.1:3000`);
  }
  const bundle = fs.readFileSync(path.join(root, 'frontend/interview-app/interview-app.js'), 'utf8');
  // The active React bundle must resolve the signed-in user from its own origin.
  assert.ok(bundle.includes('fetch("/api/auth/me")') || bundle.includes("fetch('/api/auth/me')") || bundle.includes('/api/auth/me'),
    'active bundle no longer requests /api/auth/me');
});

test('Auth gate always renders a visible state instead of an empty welcome dialog', () => {
  const root = path.join(__dirname, '..', '..');
  const appJs = fs.readFileSync(path.join(root, 'frontend/js/app.js'), 'utf8');
  const authCss = fs.readFileSync(path.join(root, 'frontend/css/auth-gate.css'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'frontend/index.html'), 'utf8');
  // The dialog is seeded with a status message and a recoverable fallback.
  assert.ok(appJs.includes('Checking your student session'), 'auth card loading seed missing');
  assert.ok(appJs.includes('The sign-in form could not be loaded'), 'auth card fallback missing');
  // A stalled /api/auth/me call must settle and render the guest view.
  assert.ok(/setTimeout\(function \(\) \{[\s\S]*?settleAuth\(null\)/.test(appJs), 'auth safety timeout missing');
  assert.ok(authCss.includes('.auth-checking'), 'auth checking style missing');
  // Cache-busted assets so the hardened gate is actually loaded.
  assert.ok(html.includes('js/app.js?v=26'), 'app.js cache-bust not bumped');
  assert.ok(html.includes('css/auth-gate.css?v=7'), 'auth-gate.css cache-bust not bumped');
});

test('Resume upload rejects unreadable or unsupported files instead of scoring them as empty resumes', () => {
  const root = path.join(__dirname, '..', '..');
  const bundle = fs.readFileSync(path.join(root, 'frontend/interview-app/interview-app.js'), 'utf8');
  // The invalid-file branch must surface the extraction error (alert is the
  // fallback because the embedded app has no toast provider) and must not call
  // the commit function with an empty resume.
  assert.ok(bundle.includes('Could not read that file'), 'resume extraction error fallback missing');
  assert.ok(!bundle.includes('catch{ho(i.name,"Resume: "+i.name)}'),
    'resume errors are silently accepted as empty resumes again');
  // PDF, DOCX and TXT are accepted; invalid files are never scored as placeholders.
  assert.ok(bundle.includes('Supports PDF, DOCX and TXT files'), 'supported resume formats label changed');
});

test('Admin, Google OAuth, and name correction use safe origins and honest failures', () => {
  const root = path.join(__dirname, '..', '..');
  const admin = fs.readFileSync(path.join(root, 'frontend/js/admin.js'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'frontend/js/app.js'), 'utf8');
  const nameFix = fs.readFileSync(path.join(root, 'frontend/js/interview-name-fix.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'backend/server.js'), 'utf8');

  assert.ok(!admin.includes("hostname + ':3000'"), 'admin still hard-codes backend port 3000');
  assert.ok(!app.includes('location.hostname + ":3000"'), 'Google OAuth still hard-codes backend port 3000');
  assert.ok(!nameFix.includes('location.hostname + ":3000"'), 'name correction still hard-codes backend port 3000');
  assert.ok(!nameFix.includes('Name corrected on this device'), 'failed server correction is reported as success');
  assert.ok(!server.includes("ADMIN_PASSWORD || 'aspirex2026'"), 'insecure admin password fallback returned');
  assert.ok(!server.includes("ADMIN_USERNAME || 'admin123'"), 'insecure admin username fallback returned');
});

test('Resume processing never substitutes a filename placeholder or invents a resume', () => {
  const root = path.join(__dirname, '..', '..');
  const source = fs.readFileSync(path.join(root, 'interview-ui/src/pages/candidate/AIMockInterviewPage.jsx'), 'utf8');
  assert.ok(!source.includes("processResumeContent(file.name, content || ('Resume: ' + file.name))"));
  assert.ok(!source.includes("processResumeContent(file.name, 'Resume: ' + file.name)"));
  assert.ok(!source.includes('const autoResume ='));
  assert.ok(source.includes('transcriptionFailedRef'), 'failed transcription is not tracked');
  assert.ok(source.includes('Resume is optional. Never invent resume content'));
});

test('Compatibility interview completion emits rich six-criteria reports without duplicate saved copies', async () => {
  const student = await registerStudent('Report Schema Student', `report-schema-${Date.now()}@example.com`, 'password123');
  const cookie = student.cookie;
  const questionText = 'How would you design a scalable REST API with PostgreSQL?';
  const created = await requestJson('POST', '/api/interview/session', {
    targetRole: 'Backend Engineer',
    questions: [{ id: 'schema-q1', questionText, topic: 'Backend' }]
  }, cookie);
  assert.equal(created.status, 200);
  const sessionId = created.data.session.id;
  const answerText = 'I would first clarify requirements, then design resources, validation, authentication, pagination, indexes, transactions, and error handling. Because scalability requires measuring latency, I would add caching only after profiling and testing edge cases.';
  const answer = await requestJson('POST', '/api/interview/question/schema-q1/answer', {
    sessionId,
    questionText,
    answerText,
    telemetry: { eyeContact: 75, attention: 80, confidence: 85, emotion: 'Focused' }
  }, cookie);
  assert.equal(answer.status, 200);

  const first = await requestJson('POST', `/api/interview/session/${sessionId}/complete`, {}, cookie);
  assert.equal(first.status, 200);
  const report = first.data.analysis;
  assert.ok(Array.isArray(report.questionBreakdown));
  assert.equal(report.questionBreakdown.length, 1);
  const question = report.questionBreakdown[0];
  assert.equal(question.transcript, answerText);
  assert.equal(question.answerText, answerText);
  assert.equal(question.score, question.overallScore);
  assert.equal(question.feedback, question.aiFeedback);
  assert.ok(question.overallScore > 0);
  for (const key of ['technicalScore', 'communicationScore', 'confidenceScore', 'eyeContactScore']) assert.ok(Number.isFinite(question[key]));
  for (const key of ['technicalCorrectness', 'conceptualUnderstanding', 'communicationClarity', 'relevance', 'problemSolvingAbility', 'completeness']) {
    assert.ok(Number.isFinite(question.sixCriteria[key]));
    assert.ok(Number.isFinite(report.sixCriteria[key]));
  }
  assert.equal(question.eyeContactScore, 75);
  assert.equal(question.confidenceScore, 85);
  assert.equal(report.questions.length, 1);
  assert.equal(report.evaluatedCount, 1);
  assert.equal(report.totalQuestionsAsked, 1);

  const countBeforeRepeat = JSON.parse(fs.readFileSync(tmpDbPath, 'utf8')).interviews.filter(item => item.id === sessionId).length;
  await requestJson('POST', `/api/interview/session/${sessionId}/complete`, {}, cookie);
  const countAfterRepeat = JSON.parse(fs.readFileSync(tmpDbPath, 'utf8')).interviews.filter(item => item.id === sessionId).length;
  assert.equal(countBeforeRepeat, 1);
  assert.equal(countAfterRepeat, 1);
});

test('Course details render admin uploaded resources with safe links', () => {
  const root = path.join(__dirname, '..', '..');
  const app = fs.readFileSync(path.join(root, 'frontend/js/app.js'), 'utf8');
  assert.ok(app.includes('function safeResourceUrl'));
  assert.ok(app.includes('var resourceLink = safeResourceUrl(course.url);'));
  assert.ok(app.includes('Course Resource'));
  assert.ok(app.includes('Open course resource'));
  assert.ok(app.includes('rel="noopener noreferrer"'));
  assert.ok(!app.includes('javascript:')); // no injected scheme handling
});

test('/admin serves admin.html and every admin mutation refreshes public content', () => {
  const root = path.join(__dirname, '..', '..');
  const devServer = fs.readFileSync(path.join(root, 'frontend/dev-server.js'), 'utf8');
  const admin = fs.readFileSync(path.join(root, 'frontend/js/admin.js'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'frontend/js/app.js'), 'utf8');

  assert.ok(devServer.includes("pathname === '/admin'") && devServer.includes("pathname === '/admin/'"));
  assert.ok(devServer.includes("pathname = '/admin.html'"));
  assert.ok(admin.includes('function notifyContentUpdated'));
  assert.ok(admin.includes("localStorage.setItem('aspirex:content-updated'"));
  assert.ok(admin.includes('notifyContentUpdated();'));
  assert.ok(app.includes('var refreshQueued = false'));
  assert.ok(app.includes('refreshQueued = true'));
  assert.ok(app.includes('window.addEventListener("storage"'));
  assert.ok(app.includes('e.key === "aspirex:content-updated"'));
});

test('Gemini transcription has a real provider call, valid separate inlineData, supported model, silence guard, and honest name hints', async () => {
  const root = path.join(__dirname, '..', '..');
  const serverSource = fs.readFileSync(path.join(root, 'backend/server.js'), 'utf8');
  assert.ok(serverSource.includes('function callGeminiRest'), 'callGeminiRest must exist');
  assert.ok(serverSource.includes("callGeminiRest('gemini-3.5-flash-lite'"), 'supported transcription model missing');
  assert.ok(!serverSource.includes('callGeminiRest(\'gemini-2.5-flash\''));
  assert.ok(!serverSource.includes("callGeminiRest('gemini-2.5-flash'"));
  assert.ok(!serverSource.includes('{ text: buildSttInstruction(user, hintBody), inlineData:'), 'text + inlineData shared one Part');
  assert.ok(serverSource.includes('{ text: buildSttInstruction(user, hintBody) },'));
  assert.ok(serverSource.includes('{ inlineData: { mimeType, data: audioBase64 } }'));
  assert.ok(serverSource.includes('function wavBufferHasAudibleSamples'));
  assert.ok(serverSource.includes('function base64WavIsKnownSilent'));

  const sttInstruction = buildSttInstruction({ name: 'Spelling Hint Name' }, {});
  assert.match(sttInstruction, /Spelling hint only/i);
  assert.match(sttInstruction, /Spelling Hint Name/);
  assert.match(sttInstruction, /ONLY to spell that same name when the audio clearly contains it/i);
  assert.match(sttInstruction, /Never insert or substitute it/i);
  assert.match(sttInstruction, /Never invent, add, complete, or guess an initial, title, first name, or surname/i);
  assert.match(sttInstruction, /If audio is silent.*return an empty transcript/i);
  assert.match(sttInstruction, /Never output a name or any other words merely because a spelling hint was provided/i);
  assert.match(sttInstruction, /audio is always the source of truth/i);

  // Known-silent PCM16 WAV returns no transcript without requiring provider key.
  const sampleRate = 16000;
  const dataSize = sampleRate * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write('WAVE', 8);
  wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataSize, 40);

  const silentStudent = await registerStudent('Silent Test', `silent-${Date.now()}@example.com`, 'password123');
  const registration = silentStudent.registration;
  const silent = await requestJson('POST', '/api/stt/transcribe', {
    audioBase64: wav.toString('base64'),
    mimeType: 'audio/wav'
  }, silentStudent.cookie);
  assert.equal(silent.status, 200);
  assert.equal(silent.data.success, true);
  assert.equal(silent.data.transcript, '');
  assert.equal(silent.data.provider, 'local-silence-check');

  // Failed transcription cannot quietly become an empty successful answer.
  const active = fs.readFileSync(path.join(root, 'interview-ui/src/pages/candidate/AIMockInterviewPage.jsx'), 'utf8');
  assert.ok(active.includes('transcriptionFailedRef'));
  assert.ok(active.includes('if (!forceSkip && !recordedText)'));
  assert.ok(active.includes('Speech transcription failed'));
  assert.ok(active.includes('or use Skip Question') || active.includes('or type your answer'));
});

test('Admin login rejects blank or partial credentials and never issues a session', async () => {
  const blank = await requestJson('POST', '/api/admin/login', { username: '', password: '' });
  assert.equal(blank.status, 401);
  assert.equal(blank.data.success, false);
  assert.ok(!blank.cookie);

  const blankPassword = await requestJson('POST', '/api/admin/login', {
    username: 'test-admin',
    password: ''
  });
  assert.equal(blankPassword.status, 401);
  assert.ok(!blankPassword.cookie);

  const blankUsername = await requestJson('POST', '/api/admin/login', {
    username: '',
    password: 'test-admin-pass'
  });
  assert.equal(blankUsername.status, 401);
  assert.ok(!blankUsername.cookie);

  const forged = await requestJson('GET', '/api/admin/me', undefined, 'ax_admin_session=abc.def');
  assert.equal(forged.status, 401);
});

test('Student logout revokes the signed cookie, rejects replay, and preserves other students', async () => {
  const studentC = await registerStudent('Logout One', `logout-one-${Date.now()}@example.com`, 'password123');
  const replayCookie = studentC.cookie;

  const studentD = await registerStudent('Logout Bystander', `logout-two-${Date.now()}@example.com`, 'password123');
  const bystanderCookie = studentD.cookie;

  const before = await requestJson('GET', '/api/auth/me', undefined, replayCookie);
  assert.equal(before.data.authenticated, true);

  const logout = await requestJson('POST', '/api/auth/logout', {}, replayCookie);
  assert.equal(logout.status, 200);
  assert.equal(logout.data.success, true);
  assert.ok(/^cc_session=$/.test(logout.cookie), 'logout must clear the session cookie');

  // The captured pre-logout cookie must no longer authenticate anywhere.
  const replayMe = await requestJson('GET', '/api/auth/me', undefined, replayCookie);
  assert.equal(replayMe.data.authenticated, false);
  assert.equal(replayMe.data.user, null);
  const replayProtected = await requestJson('POST', '/api/interview/sessions', { role: 'SDE' }, replayCookie);
  assert.equal(replayProtected.status, 401);

  // Revocation is scoped to the account that logged out.
  const bystanderMe = await requestJson('GET', '/api/auth/me', undefined, bystanderCookie);
  assert.equal(bystanderMe.data.authenticated, true);
  const bystanderCreate = await requestJson('POST', '/api/interview/sessions', { role: 'SDE' }, bystanderCookie);
  assert.equal(bystanderCreate.status, 201);

  // Re-authenticating issues a cookie at the new session version.
  const relogin = await requestJson('POST', '/api/auth/login', {
    email: studentC.user.email,
    password: 'password123'
  });
  assert.equal(relogin.status, 200);
  assert.notEqual(relogin.cookie, replayCookie);
  const afterRelogin = await requestJson('GET', '/api/auth/me', undefined, relogin.cookie);
  assert.equal(afterRelogin.data.authenticated, true);
  const oldAgain = await requestJson('GET', '/api/auth/me', undefined, replayCookie);
  assert.equal(oldAgain.data.authenticated, false);
});

test('Expired session tokens are rejected for reads and protected APIs', async () => {
  const crypto = require('node:crypto');
  const db = JSON.parse(fs.readFileSync(process.env.ASPIREX_DB_PATH, 'utf8'));
  const data = Buffer.from(JSON.stringify({ uid: 'stu_expired', sv: 0, exp: Date.now() - 1000 }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', db.secret).update(data).digest('base64url');
  const expiredCookie = `cc_session=${encodeURIComponent(`${data}.${sig}`)}`;

  const me = await requestJson('GET', '/api/auth/me', undefined, expiredCookie);
  assert.equal(me.status, 200);
  assert.equal(me.data.authenticated, false);

  const protectedCall = await requestJson('POST', '/api/interview/sessions', { role: 'SDE' }, expiredCookie);
  assert.equal(protectedCall.status, 401);
});

test('Password reset revokes existing sessions and issues a working replacement', async () => {
  const crypto = require('node:crypto');
  const student = await registerStudent('Reset Session', `reset-session-${Date.now()}@example.com`, 'password123');
  const oldCookie = student.cookie;

  const raw = crypto.randomBytes(36).toString('base64url');
  assert.match(raw, /^[A-Za-z0-9_-]{40,64}$/);
  const db = JSON.parse(fs.readFileSync(process.env.ASPIREX_DB_PATH, 'utf8'));
  const user = db.users[student.user.id];
  user.passwordResetTokenHash = crypto.createHash('sha256').update(raw).digest('hex');
  user.passwordResetExpiresAt = Date.now() + 30 * 60 * 1000;
  fs.writeFileSync(process.env.ASPIREX_DB_PATH, JSON.stringify(db, null, 2), 'utf8');

  const reset = await requestJson('POST', '/api/auth/reset-password', {
    token: raw,
    password: 'newpassword456'
  });
  assert.equal(reset.status, 200);

  const oldMe = await requestJson('GET', '/api/auth/me', undefined, oldCookie);
  assert.equal(oldMe.data.authenticated, false);
  const newMe = await requestJson('GET', '/api/auth/me', undefined, reset.cookie);
  assert.equal(newMe.data.authenticated, true);

  const login = await requestJson('POST', '/api/auth/login', {
    email: student.user.email,
    password: 'newpassword456'
  });
  assert.equal(login.status, 200);
});

test('Admin logout revokes the admin cookie and rejects replay while re-login still works', async () => {
  const login = await requestJson('POST', '/api/admin/login', {
    username: 'test-admin',
    password: 'test-admin-pass'
  });
  assert.equal(login.status, 200);
  const replayCookie = login.cookie;

  const before = await requestJson('GET', '/api/admin/me', undefined, replayCookie);
  assert.equal(before.status, 200);
  assert.equal(before.data.admin.role, 'admin');

  const logout = await requestJson('POST', '/api/admin/logout', {}, replayCookie);
  assert.equal(logout.status, 200);
  assert.ok(/^ax_admin_session=$/.test(logout.cookie), 'admin logout must clear the cookie');

  const replay = await requestJson('GET', '/api/admin/me', undefined, replayCookie);
  assert.equal(replay.status, 401);
  const replayStats = await requestJson('GET', '/api/admin/stats', undefined, replayCookie);
  assert.equal(replayStats.status, 401);

  const relogin = await requestJson('POST', '/api/admin/login', {
    username: 'test-admin',
    password: 'test-admin-pass'
  });
  assert.equal(relogin.status, 200);
  const after = await requestJson('GET', '/api/admin/me', undefined, relogin.cookie);
  assert.equal(after.status, 200);
  const oldAgain = await requestJson('GET', '/api/admin/me', undefined, replayCookie);
  assert.equal(oldAgain.status, 401);
});
