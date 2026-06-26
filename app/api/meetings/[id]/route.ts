import { NextRequest, NextResponse } from "next/server";
import {
  deleteMeeting,
  getMeeting,
  updateMeeting,
  type MeetingUpdate,
} from "@/lib/db";

export const runtime = "nodejs";

// GET /api/meetings/:id — fetch one saved meeting.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const record = getMeeting(id);
    if (!record) {
      return new NextResponse("Meeting not found.", { status: 404 });
    }
    return NextResponse.json(record);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new NextResponse(`Could not load meeting: ${message}`, {
      status: 500,
    });
  }
}

// PATCH /api/meetings/:id — edit fields (transcript, notes, etc.).
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!getMeeting(id)) {
      return new NextResponse("Meeting not found.", { status: 404 });
    }

    const body = await req.json();
    const update: MeetingUpdate = {};

    if (typeof body?.transcript === "string") update.transcript = body.transcript;
    if (typeof body?.translation === "string")
      update.translation = body.translation;
    if (typeof body?.summary === "string") update.summary = body.summary;
    if (typeof body?.notes === "string") update.notes = body.notes;
    if (typeof body?.targetLanguage === "string")
      update.targetLanguage = body.targetLanguage;
    if (Array.isArray(body?.actionItems)) update.actionItems = body.actionItems;

    const record = updateMeeting(id, update);
    return NextResponse.json(record);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new NextResponse(`Could not update meeting: ${message}`, {
      status: 500,
    });
  }
}

// DELETE /api/meetings/:id — remove a saved meeting.
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const removed = deleteMeeting(id);
    if (!removed) {
      return new NextResponse("Meeting not found.", { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new NextResponse(`Could not delete meeting: ${message}`, {
      status: 500,
    });
  }
}
