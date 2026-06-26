import { NextRequest, NextResponse, after } from "next/server";
import { createProcessingMeeting, updateMeeting } from "@/lib/db";
import "@/lib/runtime-guard";

export const runtime = "nodejs";
export const maxDuration = 300;

// POST /api/process
// Accepts the audio file, immediately creates a meeting in the "processing"
// state and returns its id. The actual transcription + summarization then runs
// in the background (not awaited), so it keeps going even if the browser tab is
// closed. The client polls GET /api/meetings/:id to see the result.
export async function POST(req: NextRequest) {
  try {
    const origin = req.nextUrl.origin;
    const form = await req.formData();
    const audio = form.get("audio");
    const targetLanguage = (form.get("targetLanguage") || "en").toString();

    if (!audio || typeof audio === "string") {
      return new NextResponse("An audio file is required.", { status: 400 });
    }

    const fileName =
      (audio as File).name || `meeting-${Date.now()}.webm`;

    // Buffer the audio now so the background task owns its own copy.
    const buffer = Buffer.from(await (audio as Blob).arrayBuffer());
    const mime = (audio as Blob).type || "audio/webm";

    const record = createProcessingMeeting(fileName, targetLanguage);

    // Run the heavy work AFTER the response is sent. `after()` is Next.js's
    // supported way to do background work: it keeps running on the Node server
    // even after the client disconnects (e.g. the tab is closed), unlike a bare
    // un-awaited promise which Next ties to the request lifecycle.
    after(() =>
      processInBackground(origin, record.id, buffer, mime, fileName, targetLanguage)
    );

    return NextResponse.json(
      { id: record.id, status: "processing" },
      { status: 202 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new NextResponse(`Could not start processing: ${message}`, {
      status: 500,
    });
  }
}

async function processInBackground(
  origin: string,
  id: string,
  buffer: Buffer,
  mime: string,
  fileName: string,
  targetLanguage: string
) {
  try {
    console.log(`[process ${id}] start transcribe (${fileName}, ${buffer.length} bytes)`);
    // 1) Transcribe
    const blob = new Blob([new Uint8Array(buffer)], { type: mime });
    const tForm = new FormData();
    tForm.append("audio", blob, fileName);

    const tRes = await fetch(`${origin}/api/transcribe`, {
      method: "POST",
      body: tForm,
    });
    if (!tRes.ok) {
      throw new Error((await tRes.text()) || "Transcription failed.");
    }
    const tData = await tRes.json();
    const transcript: string = (tData.transcript || "").toString().trim();
    if (!transcript) {
      throw new Error("No speech was detected in the audio.");
    }

    updateMeeting(id, {
      transcript,
      detectedLanguage: tData.language ?? null,
    });
    console.log(`[process ${id}] transcribed (${transcript.length} chars), summarizing`);

    // 2) Translate + summarize
    const sRes = await fetch(`${origin}/api/summarize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transcript, targetLanguage }),
    });
    if (!sRes.ok) {
      throw new Error((await sRes.text()) || "Summarization failed.");
    }
    const sData = await sRes.json();

    updateMeeting(id, {
      translation: sData.translation || "",
      summary: sData.summary || "",
      actionItems: Array.isArray(sData.actionItems) ? sData.actionItems : [],
      status: "done",
      error: null,
    });
    console.log(`[process ${id}] done`);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Processing failed.";
    console.error(`[process ${id}] failed:`, message);
    updateMeeting(id, { status: "error", error: message });
  }
}
