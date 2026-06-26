import { NextRequest, NextResponse } from "next/server";
import {
  getProviderConfig,
  N8N_SUMMARIZE_WEBHOOK_URL,
  type ProviderConfig,
} from "@/lib/ai";

export const runtime = "nodejs";
export const maxDuration = 300;

// Keep each request comfortably under typical free-tier limits (e.g. Groq's
// 12,000 tokens/minute). max_tokens counts toward this budget, so we size
// requests dynamically and chunk long transcripts.
const TPM_BUDGET = 11000;
const estTokens = (s: string) => Math.ceil(s.length / 4);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  ar: "Arabic",
  hi: "Hindi",
  zh: "Chinese",
  pt: "Portuguese",
  ru: "Russian",
  ja: "Japanese",
};

export async function POST(req: NextRequest) {
  try {
    const { transcript, targetLanguage } = await req.json();

    if (!transcript || typeof transcript !== "string") {
      return new NextResponse("A transcript is required.", { status: 400 });
    }

    const languageName = LANGUAGE_NAMES[targetLanguage] || "English";

    // --- Path 1: Forward to the n8n summarize workflow (preferred) ---
    if (N8N_SUMMARIZE_WEBHOOK_URL) {
      const res = await fetch(N8N_SUMMARIZE_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcript, targetLanguage, languageName }),
      });

      if (!res.ok) {
        const text = await res.text();
        return new NextResponse(
          `n8n summarize workflow error: ${text || res.statusText}`,
          { status: 502 }
        );
      }

      const data = await res.json();
      return NextResponse.json(normalizeResult(data));
    }

    // --- Path 2: Direct call to a free AI API (fallback) ---
    const cfg = getProviderConfig();
    if (!cfg.apiKey) {
      return new NextResponse(
        "No AI provider configured. Set GROQ_API_KEY (free) or OPENAI_API_KEY, " +
          "or configure N8N_SUMMARIZE_WEBHOOK_URL.",
        { status: 500 }
      );
    }

    // Translate (chunked) and summarize separately so each request stays within
    // the free-tier per-minute token budget.
    const translation = await translateTranscript(cfg, transcript, languageName);
    const { summary, actionItems } = await summarizeTranscript(
      cfg,
      transcript,
      languageName
    );

    return NextResponse.json({ translation, summary, actionItems });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new NextResponse(`Summarization failed: ${message}`, { status: 500 });
  }
}

// Calls the chat API with automatic retry/backoff when the per-minute token
// rate limit (HTTP 429) is hit.
async function chatComplete(
  cfg: ProviderConfig,
  messages: { role: string; content: string }[],
  maxTokens: number,
  jsonMode: boolean
): Promise<string> {
  let lastError = "";
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: cfg.chatModel,
        temperature: 0.3,
        max_tokens: maxTokens,
        ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
        messages,
      }),
    });

    if (res.status === 429) {
      lastError = await res.text();
      const waitMs = Math.min(
        parseRetryMs(lastError, res.headers.get("retry-after")),
        65000
      );
      await sleep(waitMs);
      continue;
    }

    if (!res.ok) {
      throw new Error((await res.text()) || res.statusText);
    }

    const data = await res.json();
    return data?.choices?.[0]?.message?.content || "";
  }
  throw new Error(
    `Rate limit reached and retries were exhausted. Try a shorter recording. ${lastError}`
  );
}

function parseRetryMs(body: string, header: string | null): number {
  const m = body.match(/try again in ([\d.]+)\s*s/i);
  if (m) return Math.ceil(parseFloat(m[1]) * 1000) + 600;
  const h = header ? parseFloat(header) : NaN;
  if (!Number.isNaN(h)) return Math.ceil(h * 1000) + 600;
  return 6000;
}

// Split text into chunks small enough that input + output fit the budget.
function chunkText(text: string, maxTokensPerChunk: number): string[] {
  const maxChars = maxTokensPerChunk * 4;
  const paragraphs = text.split(/\n\n+/);
  const chunks: string[] = [];
  let current = "";
  for (const p of paragraphs) {
    if (p.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      for (let i = 0; i < p.length; i += maxChars) {
        chunks.push(p.slice(i, i + maxChars));
      }
      continue;
    }
    if (current && current.length + p.length + 2 > maxChars) {
      chunks.push(current);
      current = "";
    }
    current = current ? `${current}\n\n${p}` : p;
  }
  if (current) chunks.push(current);
  return chunks;
}

async function translateTranscript(
  cfg: ProviderConfig,
  transcript: string,
  languageName: string
): Promise<string> {
  const fitsInOne =
    estTokens(transcript) + Math.ceil(estTokens(transcript) * 1.9) + 400 <
    TPM_BUDGET;
  const chunks = fitsInOne ? [transcript] : chunkText(transcript, 3000);

  const out: string[] = [];
  for (const chunk of chunks) {
    const inputTokens = estTokens(chunk);
    const maxOut = Math.min(
      Math.ceil(inputTokens * 1.9) + 200,
      TPM_BUDGET - inputTokens - 400
    );
    const content = await chatComplete(
      cfg,
      [
        {
          role: "system",
          content: `You are a professional translator. Translate the user's text into ${languageName}. Keep any "Speaker N:" labels and line breaks. Output ONLY the translation, with no preface, notes or quotes.`,
        },
        { role: "user", content: chunk },
      ],
      Math.max(512, maxOut),
      false
    );
    out.push(content.trim());
  }
  return out.join("\n\n");
}

async function summarizeTranscript(
  cfg: ProviderConfig,
  transcript: string,
  languageName: string
): Promise<{ summary: string; actionItems: string[] }> {
  let source = transcript;

  // If the transcript is too big to summarize in one shot, condense it first.
  if (estTokens(transcript) + 1000 + 400 > TPM_BUDGET) {
    const chunks = chunkText(transcript, 3000);
    const partials: string[] = [];
    for (const c of chunks) {
      const maxOut = Math.min(700, TPM_BUDGET - estTokens(c) - 400);
      const p = await chatComplete(
        cfg,
        [
          {
            role: "system",
            content:
              "Summarize this part of a meeting transcript into concise bullet points capturing key facts, decisions and tasks. Output plain text only.",
          },
          { role: "user", content: c },
        ],
        Math.max(300, maxOut),
        false
      );
      partials.push(p.trim());
    }
    source = partials.join("\n");
  }

  const content = await chatComplete(
    cfg,
    [
      {
        role: "system",
        content:
          "You are an expert meeting assistant. Reply with strict, valid JSON only.",
      },
      {
        role: "user",
        content: `Based on this meeting content:\n\n"""${source}"""\n\nReturn ONLY a JSON object with exactly these keys:\n- "summary": a clear 4-8 sentence summary capturing key points and decisions.\n- "actionItems": an array of short action item strings (empty array if none).\n\nIMPORTANT: Write the "summary" text and every "actionItems" entry entirely in ${languageName}, even though the JSON keys stay in English. No markdown, no code fences.`,
      },
    ],
    1200,
    true
  );

  const parsed = parseModelJson(content);
  return {
    summary: (parsed.summary || "").toString(),
    actionItems: Array.isArray(parsed.actionItems)
      ? parsed.actionItems.map((x: unknown) => String(x))
      : [],
  };
}

function parseModelJson(content: string): any {
  try {
    return JSON.parse(content);
  } catch {
    // Strip code fences or surrounding text and retry.
    const match = content.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        /* fall through */
      }
    }
    // Last resort: recover individual fields from possibly-truncated JSON.
    return recoverPartialJson(content);
  }
}

// Extract translation/summary text even if the JSON was cut off mid-output.
function recoverPartialJson(content: string): any {
  const grab = (key: string) => {
    const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`, "i");
    const m = content.match(re);
    if (!m) return "";
    try {
      // Re-wrap and parse to decode escape sequences like \n and \".
      return JSON.parse(`"${m[1]}"`);
    } catch {
      return m[1].replace(/\\n/g, "\n").replace(/\\"/g, '"');
    }
  };
  return {
    translation: grab("translation"),
    summary: grab("summary"),
    actionItems: [],
  };
}

function normalizeResult(data: any) {
  return {
    translation: (data?.translation || "").toString(),
    summary: (data?.summary || "").toString(),
    actionItems: Array.isArray(data?.actionItems)
      ? data.actionItems.map((x: unknown) => String(x))
      : [],
  };
}
