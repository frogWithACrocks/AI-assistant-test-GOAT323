import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// Single shared SQLite connection (file-based — no server required).
let db: DatabaseSync | null = null;

function getDb(): DatabaseSync {
  if (db) return db;

  const dataDir = join(process.cwd(), "data");
  mkdirSync(dataDir, { recursive: true });

  db = new DatabaseSync(join(dataDir, "meetings.db"));
  db.exec(`
    CREATE TABLE IF NOT EXISTS meetings (
      id                TEXT PRIMARY KEY,
      created_at        TEXT NOT NULL,
      file_name         TEXT,
      detected_language TEXT,
      target_language   TEXT,
      transcript        TEXT NOT NULL,
      translation       TEXT,
      summary           TEXT,
      action_items      TEXT
    );
  `);

  // Lightweight migrations: add newer columns to existing databases.
  // SQLite throws if the column already exists, so each is wrapped safely.
  for (const stmt of [
    `ALTER TABLE meetings ADD COLUMN status TEXT NOT NULL DEFAULT 'done'`,
    `ALTER TABLE meetings ADD COLUMN error TEXT`,
    `ALTER TABLE meetings ADD COLUMN notes TEXT NOT NULL DEFAULT ''`,
  ]) {
    try {
      db.exec(stmt);
    } catch {
      /* column already exists — ignore */
    }
  }

  // Any meeting still marked "processing" at startup belongs to a background
  // job that was killed when the server stopped/restarted. It can never finish,
  // so mark it as errored (the user can delete it or record again).
  try {
    db.exec(
      `UPDATE meetings
         SET status = 'error',
             error = 'Processing was interrupted (server restarted). Please record or upload again.'
       WHERE status = 'processing'`
    );
  } catch {
    /* ignore */
  }

  return db;
}

export type MeetingStatus = "processing" | "done" | "error";

export type MeetingInput = {
  fileName?: string;
  detectedLanguage?: string;
  targetLanguage?: string;
  transcript: string;
  translation?: string;
  summary?: string;
  actionItems?: string[];
  notes?: string;
  status?: MeetingStatus;
};

export type MeetingUpdate = Partial<{
  detectedLanguage: string | null;
  targetLanguage: string | null;
  transcript: string;
  translation: string | null;
  summary: string | null;
  actionItems: string[];
  notes: string;
  status: MeetingStatus;
  error: string | null;
}>;

export type MeetingRecord = {
  id: string;
  createdAt: string;
  fileName: string | null;
  detectedLanguage: string | null;
  targetLanguage: string | null;
  transcript: string;
  translation: string | null;
  summary: string | null;
  actionItems: string[];
  notes: string;
  status: MeetingStatus;
  error: string | null;
};

type Row = {
  id: string;
  created_at: string;
  file_name: string | null;
  detected_language: string | null;
  target_language: string | null;
  transcript: string;
  translation: string | null;
  summary: string | null;
  action_items: string | null;
  notes: string | null;
  status: string | null;
  error: string | null;
};

function rowToRecord(row: Row): MeetingRecord {
  let actionItems: string[] = [];
  try {
    actionItems = row.action_items ? JSON.parse(row.action_items) : [];
  } catch {
    actionItems = [];
  }
  return {
    id: row.id,
    createdAt: row.created_at,
    fileName: row.file_name,
    detectedLanguage: row.detected_language,
    targetLanguage: row.target_language,
    transcript: row.transcript,
    translation: row.translation,
    summary: row.summary,
    actionItems,
    notes: row.notes ?? "",
    status: (row.status as MeetingStatus) ?? "done",
    error: row.error,
  };
}

export function createMeeting(input: MeetingInput): MeetingRecord {
  const conn = getDb();
  const id = randomUUID();
  const createdAt = new Date().toISOString();

  conn
    .prepare(
      `INSERT INTO meetings
        (id, created_at, file_name, detected_language, target_language,
         transcript, translation, summary, action_items, notes, status, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      createdAt,
      input.fileName ?? null,
      input.detectedLanguage ?? null,
      input.targetLanguage ?? null,
      input.transcript,
      input.translation ?? null,
      input.summary ?? null,
      JSON.stringify(input.actionItems ?? []),
      input.notes ?? "",
      input.status ?? "done",
      null
    );

  return getMeeting(id)!;
}

// Create an empty record in the "processing" state, returned immediately so the
// client gets an id while transcription continues in the background.
export function createProcessingMeeting(
  fileName: string | null,
  targetLanguage: string | null
): MeetingRecord {
  return createMeeting({
    fileName: fileName ?? undefined,
    targetLanguage: targetLanguage ?? undefined,
    transcript: "",
    status: "processing",
  });
}

const UPDATE_COLUMNS: Record<keyof MeetingUpdate, string> = {
  detectedLanguage: "detected_language",
  targetLanguage: "target_language",
  transcript: "transcript",
  translation: "translation",
  summary: "summary",
  actionItems: "action_items",
  notes: "notes",
  status: "status",
  error: "error",
};

export function updateMeeting(
  id: string,
  update: MeetingUpdate
): MeetingRecord | null {
  const conn = getDb();
  const sets: string[] = [];
  const values: unknown[] = [];

  for (const key of Object.keys(update) as (keyof MeetingUpdate)[]) {
    const column = UPDATE_COLUMNS[key];
    if (!column) continue;
    let value: unknown = update[key];
    if (key === "actionItems") {
      value = JSON.stringify(Array.isArray(value) ? value : []);
    }
    sets.push(`${column} = ?`);
    values.push(value ?? null);
  }

  if (sets.length === 0) return getMeeting(id);

  values.push(id);
  conn
    .prepare(`UPDATE meetings SET ${sets.join(", ")} WHERE id = ?`)
    .run(...(values as never[]));

  return getMeeting(id);
}

export function listMeetings(): MeetingRecord[] {
  const conn = getDb();
  const rows = conn
    .prepare(`SELECT * FROM meetings ORDER BY created_at DESC`)
    .all() as Row[];
  return rows.map(rowToRecord);
}

export function getMeeting(id: string): MeetingRecord | null {
  const conn = getDb();
  const row = conn
    .prepare(`SELECT * FROM meetings WHERE id = ?`)
    .get(id) as Row | undefined;
  return row ? rowToRecord(row) : null;
}

export function deleteMeeting(id: string): boolean {
  const conn = getDb();
  const result = conn.prepare(`DELETE FROM meetings WHERE id = ?`).run(id);
  return result.changes > 0;
}
