# Aspirexa

---

# 🎓 ASPIREX

> **Learn · Practice · Get Placed**  
> An expert-led technical career platform helping students crack placements with interactive courses, structured roadmaps, notes, session recordings, problem-solving trackers, timed mock assessments, and an intelligent AI mock interview simulator.

---

## 🌟 Modules Included

1. **Home**: Hero section featuring an interactive Three.js 3D character, dynamic stats counter, community links (WhatsApp, Instagram, Telegram), testimonials, and FAQs.
2. **Courses Catalog & Detail View**: Live online courses with syllabus breakdown, hands-on capstone projects, and the supplied enrollment QR image in a responsive course popup.
3. **Roadmaps**: Structured stage-by-stage learning roadmaps (e.g., Full Stack, Java Backend, Python, Data Science) with milestone checkboxes.
4. **Notes**: Handwritten revision notes, AI summaries, and PDFs with categorical filters and download links.
5. **Recordings**: Class recordings and technical masterclasses with direct video links.
6. **Practice Problem Tracker**: Curated LeetCode problems (DSA, Python, SQL) with progress tracking, category filters, real-time search, and state persistence.
7. **Mock Tests & Assessments**: Timed placement exam simulator across Aptitude, Computer Networks, Operating Systems, DBMS, SQL, and CS Fundamentals with instant question-by-question scoring and retake capabilities.
8. **AI Mock Interview Hub**: Realistic conversational AI interview preparation module offering:
   - **Interview Setup**: Select Job Role & Technology, Experience Level, Difficulty (`Easy`, `Medium`, `Hard`), Interview Type (`HR`, `Technical`, `Coding`, `Behavioral`, `Mixed`, plus Core CS, Resume-Based, Company-Based, and Group Discussion), Duration (`5`–`30` mins), and Male (`Alex Morgan`) or Female (`Jordan Lee`) AI Interviewer Avatar.
   - **Interactive Talking Avatar & Voice Studio**: Out-of-the-box lip-synced SVG talking avatar (`AspirexAvatar`) with optional HeyGen LiveAvatar video upgrade, natural TTS (Gemini TTS when `GEMINI_API_KEY` is configured or natural gender-matched Web Speech Synthesis), synchronized live subtitles with active word tracking, real-time microphone Speech-to-Text (`SpeechRecognition`), live WebAudio waveform, pulsing recording indicator, natural pause detection (`Hold Thought`), voice barge-in/interruptions, Repeat Question, Mute, Camera On/Off, and network interruption recovery.
   - **Adaptive AI Questioning & 6-Criteria Evaluation**: Asks one question at a time without repetition, evaluates each answer across Technical Correctness, Conceptual Understanding, Communication Clarity, Relevance, Problem-Solving Ability, and Completeness before proceeding, asks contextual follow-ups, and dynamically adapts difficulty up or down.
   - **Comprehensive Final Report**: Overall score out of 100, category-wise & topic-wise performance, question-wise evaluations with suggested improved answers, strengths, weaknesses, recommended learning topics, and a 3-phase Personalized Practice Roadmap.
   - **Privacy & Device Cleanup**: Explicit permission prompt before accessing camera/microphone, and guaranteed stopping/release of all camera tracks, microphone streams, speech synthesis, and speech recognition when the interview ends or the candidate navigates away. Raw video and audio are never saved.
9. **Student Dashboard**: Persistent profile tracking enrolled courses, solved problem streak, mock test scores, and AI interview performance history.
10. **Theme Toggle**: One-click light and dark mode switching with modern glassmorphism design.

---

## 🚀 Quick Start Guide

### Option 1: Running in Google Antigravity

1. Open **Google Antigravity**.
2. Open this folder (`aspirex-Shared`) as your workspace.
3. Install dependencies and start the project by opening the terminal in Antigravity and running:
   ```bash
   npm install
   npm start
   ```
4. Open your browser and navigate to:
   - **http://localhost:8080/** (or `http://localhost:5500/` / `http://localhost:3000/`)

---

### Option 2: Running with Node.js (Any Terminal)

Ensure [Node.js](https://nodejs.org/) (v16 or higher) is installed.

```bash
# 1. Navigate to the project directory
cd aspirex-Shared

# 2. Install dependencies and start the server
npm install
npm start
```

Open **http://localhost:8080/** in your browser.

---

## ⚙️ LiveAvatar Setup

The live interview room requires HeyGen LiveAvatar credentials and production avatar IDs. The provider API key stays on the backend; the browser receives only a short-lived session token.

1. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
2. Set the LiveAvatar API key and the male/female avatar IDs from your HeyGen account:
   ```env
   LIVEAVATAR_API_KEY=your_liveavatar_api_key
   LIVEAVATAR_SANDBOX=false
   LIVEAVATAR_AVATAR_FEMALE=your_female_avatar_uuid
   LIVEAVATAR_AVATAR_MALE=your_male_avatar_uuid
   ```
   Optional default voice IDs can also be supplied:
   ```env
   LIVEAVATAR_VOICE_FEMALE=your_female_voice_uuid
   LIVEAVATAR_VOICE_MALE=your_male_voice_uuid
   ```
3. Restart the server with `npm start`, sign in, and open the AI interview module. The candidate must grant camera access for the local preview and microphone access when starting a spoken answer.

`LIVEAVATAR_SANDBOX=true` is for provider testing and supports only HeyGen's Wayne male avatar; it cannot provide the female interviewer. Production avatar IDs are required for both interviewer options. The LiveAvatar Web SDK is loaded from a pinned CDN version in `frontend/index.html`; no client-side API secret or additional SDK install is needed.

The interview evaluation engine can use `GEMINI_API_KEY` for generated adaptive evaluation. Without Gemini, ASPIREX uses its built-in semantic rubric engine. Configure Gemini separately if needed:
```env
GEMINI_API_KEY=your_gemini_api_key
```

---

## 🔑 Google Sign-In Setup

The login page shows **Continue with Google** plus email/password. The Google button is hidden until a Google OAuth client is configured, so students never see a "not configured" error.

1. Open **Google Cloud Console → APIs & Services → Credentials**.
2. Configure the OAuth consent screen (External is fine for testing; add your own Google account as a test user).
3. Create **Credentials → OAuth client ID → Web application**.
4. Add the authorized origins and redirect URIs:

   | Field | Local development | Production |
   | --- | --- | --- |
   | Authorized JavaScript origin | `http://localhost:4000` | `https://your-domain.example` |
   | Authorized redirect URI | `http://localhost:4000/api/auth/google/callback` | `https://your-domain.example/api/auth/google/callback` |

5. Copy the generated values into `.env` and restart the backend:
   ```env
   APP_BASE_URL=http://localhost:4000
   GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=your-client-secret
   # Optional if the callback is not on the same host as the API:
   # GOOGLE_OAUTH_REDIRECT=http://localhost:4000/api/auth/google/callback
   ```
6. Verify with `GET /api/auth/google/status`; it should return `{"success":true,"configured":true}`.

Google sign-in creates a normal student account on first use and links the Google ID to an existing account with the same verified email. When the variables are absent, no request is sent to Google and the button is simply hidden.

---

## 🗄️ Supabase Setup (cloud login storage)

Supabase Auth stores and verifies email/password accounts when configured. The app keeps its signed session cookie and per-student progress locally, and mirrors each account's Supabase user ID, so existing data is untouched.

1. Open **Supabase Dashboard → Project Settings → API Keys**.
2. Copy the **Project URL**, **publishable (anon) key**, and **secret (service_role) key**.
3. Add them to `.env` and restart the backend:
   ```env
   SUPABASE_URL=https://your-project.supabase.co
   SUPABASE_ANON_KEY=your-publishable-key
   SUPABASE_SERVICE_ROLE_KEY=your-secret-key
   ```
4. Verify with `GET /api/auth/supabase/status` (`configured:true`, `reachable:true`) or, while signed in as admin, `GET /api/admin/supabase`.

Behaviour:

- **New sign-ups** are created in Supabase Auth with a confirmed email, then mirrored locally.
- **Sign-ins** are verified against Supabase first.
- **Existing local accounts** keep working and are linked to Supabase on their next successful sign-in (the password is only available at that moment).
- **Password resets** update both the local hash and the Supabase password.
- If Supabase is unreachable, the backend falls back to local password hashes so no student is locked out.

The secret/service_role key is only read by the backend. Never expose it in frontend code. `backend/supabase_schema.sql` remains optional and is only needed if you later move tables (notes, interview history, etc.) into Supabase; the login integration itself does not require it.

---

## 📁 Project Structure

```text
aspirex-main/
├── backend/
│   ├── server.js               # HTTP server, auth, AI proxy, static assets & session APIs
│   ├── interview-agent.js      # Adaptive questioning, 6-criteria evaluation & roadmap engine
│   ├── interview-models.js     # Normalized models & validation for sessions, questions, responses, scores, reports & history
│   ├── supabase.js             # Supabase Auth bridge (create/verify/link accounts, fail-soft fallback)
│   ├── supabase_schema.sql     # Optional PostgreSQL / Supabase schema with RLS policies
│   └── tests/
│       └── interview.test.js   # Automated API & media cleanup lifecycle tests
├── frontend/
│   ├── assets/                 # Logos, favicon, QR & study notes
│   ├── css/style.css           # Design system, studio, subtitles, waveform & responsive styles
│   ├── js/
│   │   ├── app.js              # SPA router, auth, configuration UI & dashboard
│   │   ├── data.js             # Courses, practice trackers & interview tracks
│   │   ├── interview-avatar.js # Lip-synced male & female talking SVG avatar
│   │   ├── interview-voice-engine.js # WebAudio VAD, TTS, STT & strict track cleanup
│   │   └── interview-studio.js # Conversational room, subtitles, waveform & final report
│   └── index.html              # Single-page markup
├── .env.example                # Backend environment template (API keys stay server-side)
├── package.json                # Launch & test scripts (`npm start`, `npm test`)
└── README.md                   # Project documentation
```

### Running Tests

```bash
npm test
```

---

## 🔒 Security & Privacy

- **No Exposed API Keys**: Gemini and email-delivery credentials are kept strictly on the backend and are never sent to the client browser.
- **Local Persistence**: Student accounts, course enrollments, solved problems, and test history are stored in the server's local `.data/cc_db.local.json` database. Course enrollment writes are authenticated and validated by the server.
- **Student Authentication**: All website sections require a signed-in student session. Sessions persist for seven days; signing out clears the session and returns to the dedicated login page.
- **Password Recovery**: Configure `RESEND_API_KEY`, a verified `RESEND_FROM_EMAIL`, and the public `APP_BASE_URL` in `.env` to send single-use password reset links. Reset links expire after 30 minutes. Password reset is unavailable until email delivery is configured.
- **Course Enrollment**: **Enroll Now** links to the course enrollment form at `https://forms.gle/PZWxJQGUXpBsqfrk6`. Authenticated in-app enrollment remains validated by the server endpoint.

---

### Password Reset Email Setup

Add these values to `.env` (never commit the file):

```env
RESEND_API_KEY=your_resend_api_key
RESEND_FROM_EMAIL=ASPIREX <verified-sender@your-domain.example>
APP_BASE_URL=https://your-public-aspirex-domain.example
```

The sender address/domain must be verified with Resend. `APP_BASE_URL` must be the public site origin without a path, query, or trailing slash.

---

## 📄 License
This project is open-source under the [MIT License](LICENSE).
