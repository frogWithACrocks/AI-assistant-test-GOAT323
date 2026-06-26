import { NextRequest, NextResponse } from "next/server";
import { getProviderConfig, N8N_TRANSCRIBE_WEBHOOK_URL } from "@/lib/ai";

// Allow large audio uploads and longer processing time.
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const audio = form.get("audio");

    if (!(audio instanceof File)) {
      return new NextResponse("No audio file was provided.", { status: 400 });
    }

    // --- Path 1: Forward to the n8n transcription workflow (preferred) ---
    if (N8N_TRANSCRIBE_WEBHOOK_URL) {
      const forward = new FormData();
      forward.append("audio", audio, audio.name || "audio.webm");

      const res = await fetch(N8N_TRANSCRIBE_WEBHOOK_URL, {
        method: "POST",
        body: forward,
      });

      if (!res.ok) {
        const text = await res.text();
        return new NextResponse(
          `n8n transcription workflow error: ${text || res.statusText}`,
          { status: 502 }
        );
      }

      const data = await safeJson(res);
      return NextResponse.json({
        transcript: extractTranscript(data),
        language: data?.language,
      });
    }

    // --- Path 2: Deepgram with speaker diarization (optional, "who said what") ---
    if (process.env.DEEPGRAM_API_KEY) {
      return await transcribeWithDeepgram(audio);
    }

    // --- Path 3: Direct call to a free AI API (fallback, works out of the box) ---
    const cfg = getProviderConfig();
    if (!cfg.apiKey) {
      return new NextResponse(
        "No AI provider configured. Set GROQ_API_KEY (free) or OPENAI_API_KEY, " +
          "or configure N8N_TRANSCRIBE_WEBHOOK_URL.",
        { status: 500 }
      );
    }

    const openaiForm = new FormData();
    openaiForm.append("file", audio, audio.name || "audio.webm");
    openaiForm.append("model", cfg.transcribeModel);
    openaiForm.append("response_format", "json");

    const res = await fetch(`${cfg.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      body: openaiForm,
    });

    if (!res.ok) {
      const text = await res.text();
      return new NextResponse(
        `Transcription API error: ${text || res.statusText}`,
        { status: 502 }
      );
    }

    const data = await res.json();
    return NextResponse.json({
      transcript: (data.text || "").trim(),
      language: data.language,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new NextResponse(`Transcription failed: ${message}`, { status: 500 });
  }
}

async function safeJson(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

// Transcribe with Deepgram and label speakers (diarization).
async function transcribeWithDeepgram(audio: File): Promise<NextResponse> {
  const buffer = Buffer.from(await audio.arrayBuffer());

  const params = new URLSearchParams({
    model: "nova-2",
    smart_format: "true",
    punctuate: "true",
    diarize: "true",
    utterances: "true",
    detect_language: "true",
  });

  const res = await fetch(`https://api.deepgram.com/v1/listen?${params}`, {
    method: "POST",
    headers: {
      Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`,
      "Content-Type": audio.type || "audio/webm",
    },
    body: buffer,
  });

  if (!res.ok) {
    const text = await res.text();
    return new NextResponse(
      `Deepgram transcription error: ${text || res.statusText}`,
      { status: 502 }
    );
  }

  const data = await res.json();
  const channel = data?.results?.channels?.[0];
  const alt = channel?.alternatives?.[0];
  const utterances = data?.results?.utterances || [];

  let transcript = "";
  if (Array.isArray(utterances) && utterances.length > 0) {
    // Build a "Speaker N: ..." transcript, merging consecutive same-speaker turns.
    let lastSpeaker: number | null = null;
    for (const u of utterances) {
      const speaker = typeof u.speaker === "number" ? u.speaker : 0;
      const text = (u.transcript || "").trim();
      if (!text) continue;
      if (speaker !== lastSpeaker) {
        transcript += `${transcript ? "\n\n" : ""}Speaker ${speaker + 1}: ${text}`;
        lastSpeaker = speaker;
      } else {
        transcript += ` ${text}`;
      }
    }
  } else {
    transcript = (alt?.transcript || "").trim();
  }

  return NextResponse.json({
    transcript: transcript.trim(),
    language: channel?.detected_language,
  });
}

// n8n responses can vary in shape; try the common keys.
function extractTranscript(data: any): string {
  if (!data) return "";
  if (typeof data === "string") return data.trim();
  return (
    data.transcript ||
    data.text ||
    data.transcription ||
    data?.body?.text ||
    ""
  )
    .toString()
    .trim();
}
