import { NextRequest, NextResponse } from "next/server";
import { createMeeting, listMeetings } from "@/lib/db";

export const runtime = "nodejs";

// GET /api/meetings — list all saved meetings (newest first).
export async function GET() {
  try {
    return NextResponse.json({ meetings: listMeetings() });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new NextResponse(`Could not load history: ${message}`, {
      status: 500,
    });
  }
}

// POST /api/meetings — save a processed meeting.
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const transcript = (body?.transcript || "").toString().trim();
    if (!transcript) {
      return new NextResponse("A transcript is required.", { status: 400 });
    }

    const record = createMeeting({
      fileName: body?.fileName,
      detectedLanguage: body?.detectedLanguage,
      targetLanguage: body?.targetLanguage,
      transcript,
      translation: body?.translation,
      summary: body?.summary,
      actionItems: Array.isArray(body?.actionItems) ? body.actionItems : [],
    });

    return NextResponse.json(record, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new NextResponse(`Could not save meeting: ${message}`, {
      status: 500,
    });
  }
}
