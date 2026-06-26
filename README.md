# 🎙️ Meeting AI

Record or upload a meeting and instantly get a **transcript**, **translation** and **summary** (with action items). Built for people with **minimal coding or AI knowledge**.

- **Frontend:** Next.js (App Router) + Tailwind CSS
- **Automation:** two simple **n8n** workflows
- **AI:** a **free** transcription + summarization API (Groq Whisper + LLM, or OpenAI)

---

## ✨ What it does

1. You **record** a meeting in the browser or **upload** an audio file.
2. The audio is **transcribed** to text.
3. The transcript is **translated** into your chosen language.
4. You get a clean **summary** + **action items**, ready to copy.

---

## 🚀 Quick start (works in ~2 minutes)

### 1. Install

```bash
npm install
```

### 2. Add a free AI key

Copy the example env file:

```bash
copy .env.local.example .env.local      # Windows
# cp .env.local.example .env.local      # macOS / Linux
```

Get a **free** API key from **[console.groq.com](https://console.groq.com)** and paste it:

```env
GROQ_API_KEY=your_free_key_here
```

> Groq's free tier covers both Whisper transcription and the summarization model.
> Prefer OpenAI? Set `AI_PROVIDER=openai` and `OPENAI_API_KEY` instead.

### 3. Run

```bash
npm run dev
```

Open **http://localhost:3000** — record or upload audio and watch it work. 🎉

That's it. The app runs fully on its own using the free API.

---

## 🔗 Using the n8n workflows (recommended architecture)

The app can route the AI work through **n8n** instead of calling the API directly. This keeps your automation visual and easy to extend.

### 1. Start n8n

```bash
npx n8n
```

Open **http://localhost:5678**.

### 2. Set your AI key for n8n

Stop n8n, then start it with your key available as an environment variable:

```powershell
# Windows (PowerShell)
$env:GROQ_API_KEY="your_free_key_here"; npx n8n
```

```bash
# macOS / Linux
GROQ_API_KEY=your_free_key_here npx n8n
```

### 3. Import the workflows

In n8n: **menu → Import from File** and import both:

- `n8n/1-transcription-workflow.json`
- `n8n/2-translate-summarize-workflow.json`

Open each workflow, click **Active** (top-right) to turn it on, then copy its **Production webhook URL**.

### 4. Point the app at n8n

In `.env.local`:

```env
N8N_TRANSCRIBE_WEBHOOK_URL=http://localhost:5678/webhook/transcribe
N8N_SUMMARIZE_WEBHOOK_URL=http://localhost:5678/webhook/summarize
```

Restart `npm run dev`. The app now calls your n8n workflows. ✅

---

## 🧠 How it fits together

```
 Browser (record / upload)
        │
        ▼
 Next.js API routes  ──►  n8n webhook  ──►  Free AI API (Whisper / LLM)
 /api/transcribe          (workflow 1)
 /api/summarize           (workflow 2)
        ▲                                         │
        └─────────────── results ◄────────────────┘
```

- If the `N8N_*` webhook URLs are set → the app uses **n8n**.
- If they're not set → the app calls the **AI API directly** (so it always works out of the box).

---

## 📁 Project structure

```
app/
  layout.tsx              App shell + Tailwind
  page.tsx                The whole UI (record, upload, results)
  globals.css             Tailwind + small styles
  api/
    transcribe/route.ts   Audio → text  (n8n or direct API)
    summarize/route.ts    Text → translation + summary (n8n or direct API)
    meetings/route.ts     List / save meetings (SQLite)
    meetings/[id]/route.ts  Fetch / delete one meeting
lib/
  ai.ts                   AI provider configuration
  db.ts                   SQLite persistence (built-in node:sqlite)
n8n/
  1-transcription-workflow.json
  2-translate-summarize-workflow.json
data/                     Local SQLite database (auto-created, git-ignored)
.env.local.example        Copy to .env.local
```

> **Saved meetings:** every processed meeting is stored in a local SQLite file
> at `data/meetings.db` (no server to install — uses Node's built-in
> `node:sqlite`, requires Node 22+). Past meetings appear under
> **"Past meetings"** in the app; click one to reload it, or delete it.

---

## 🛠️ Troubleshooting

| Problem | Fix |
| --- | --- |
| "No AI provider configured" | Add `GROQ_API_KEY` (or `OPENAI_API_KEY`) to `.env.local` and restart. |
| Microphone won't start | Allow mic permission in the browser; use `http://localhost` or HTTPS. |
| n8n "workflow error" | Make sure both workflows are **Active** and `GROQ_API_KEY` was set when starting n8n. |
| Empty transcript | Record clearer audio / check the file actually contains speech. |

---

Built with ❤️ using Next.js, Tailwind CSS, n8n and a free AI API.
