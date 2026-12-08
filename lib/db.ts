import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";

export const DATA_DIR = process.env.SHOTFORGE_DATA_DIR ?? path.join(process.cwd(), "data");
mkdirSync(DATA_DIR, { recursive: true });

const g = globalThis as unknown as { __db?: Database.Database };
export const db: Database.Database = g.__db ?? (g.__db = open());

function open() {
  const d = new Database(path.join(DATA_DIR, "shotforge.db"));
  d.pragma("journal_mode = WAL");
  d.pragma("foreign_keys = ON");
  d.exec(`
  CREATE TABLE IF NOT EXISTS concepts (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, original_prompt TEXT NOT NULL DEFAULT '',
    style TEXT NOT NULL DEFAULT '', style_bible TEXT NOT NULL DEFAULT '',
    target_duration INTEGER NOT NULL DEFAULT 600, shot_seconds INTEGER NOT NULL DEFAULT 10,
    aspect TEXT NOT NULL DEFAULT '16:9', status TEXT NOT NULL DEFAULT 'draft',
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS shots (
    id TEXT PRIMARY KEY, concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL, duration_seconds REAL NOT NULL DEFAULT 10,
    narrative TEXT NOT NULL DEFAULT '', camera_notes TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
    compact_code TEXT NOT NULL DEFAULT '',
    start_frame_url TEXT, mid_frame_url TEXT, end_frame_url TEXT,
    status TEXT NOT NULL DEFAULT 'draft', ai_status TEXT NOT NULL DEFAULT 'idle', ai_error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS shots_concept ON shots(concept_id, ord);
  CREATE TABLE IF NOT EXISTS shot_versions (
    id TEXT PRIMARY KEY, shot_id TEXT NOT NULL REFERENCES shots(id) ON DELETE CASCADE,
    label TEXT NOT NULL DEFAULT '', narrative TEXT NOT NULL, compact_code TEXT NOT NULL,
    camera_notes TEXT NOT NULL DEFAULT '', frames TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS versions_shot ON shot_versions(shot_id, created_at);
  CREATE TABLE IF NOT EXISTS generated_videos (
    id TEXT PRIMARY KEY, concept_id TEXT NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    shot_id TEXT REFERENCES shots(id) ON DELETE SET NULL,
    type TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL DEFAULT '',
    video_url TEXT, request_url TEXT, generation_params TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'queued', progress REAL NOT NULL DEFAULT 0, error TEXT,
    batch_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS videos_concept ON generated_videos(concept_id, created_at);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const cols = (d.prepare(`PRAGMA table_info(shots)`).all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("rendered_code")) d.exec(`ALTER TABLE shots ADD COLUMN rendered_code TEXT`);
  // how this shot connects FROM the previous one: continue (same moment, camera carries on) | dissolve | cut
  if (!cols.includes("transition")) d.exec(`ALTER TABLE shots ADD COLUMN transition TEXT NOT NULL DEFAULT 'dissolve'`);
  const vcols = (d.prepare(`PRAGMA table_info(generated_videos)`).all() as { name: string }[]).map((c) => c.name);
  if (!vcols.includes("attempts")) d.exec(`ALTER TABLE generated_videos ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`);
  d.exec(`
  CREATE TABLE IF NOT EXISTS video_segments (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES generated_videos(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL, t0 REAL NOT NULL, t1 REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',      -- pending | submitted | done | error
    remote TEXT NOT NULL DEFAULT '{}',          -- provider request ids/urls so polling can resume after a restart
    out_path TEXT, remote_url TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(job_id, idx)
  );`);
  return d;
}

export const newId = () => nanoid(10);

export interface Concept {
  id: string; title: string; original_prompt: string; style: string; style_bible: string;
  target_duration: number; shot_seconds: number; aspect: string; status: string;
  created_at: string; updated_at: string;
}
export interface Shot {
  id: string; concept_id: string; ord: number; duration_seconds: number;
  narrative: string; camera_notes: string; notes: string; compact_code: string;
  start_frame_url: string | null; mid_frame_url: string | null; end_frame_url: string | null;
  rendered_code: string | null;
  transition: "continue" | "dissolve" | "cut";
  status: "draft" | "final"; ai_status: "idle" | "working" | "error"; ai_error: string | null;
  created_at: string; updated_at: string;
}
export interface ShotVersion { id: string; shot_id: string; label: string; narrative: string; compact_code: string; camera_notes: string; frames: string; created_at: string }
export interface GeneratedVideo {
  id: string; concept_id: string; shot_id: string | null; type: "long_segment" | "short" | "long_stitched" | "summary_short";
  provider: string; model: string; video_url: string | null; request_url: string | null; generation_params: string;
  status: "queued" | "running" | "done" | "error" | "dry_run" | "cancelled"; progress: number; error: string | null; batch_id: string | null; attempts: number;
  created_at: string; updated_at: string;
}

// ---------- concepts ----------
export const concepts = {
  list(): (Concept & { shot_count: number; final_count: number; thumb: string | null })[] {
    return db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM shots s WHERE s.concept_id=c.id) shot_count,
      (SELECT COUNT(*) FROM shots s WHERE s.concept_id=c.id AND s.status='final') final_count,
      (SELECT s.mid_frame_url FROM shots s WHERE s.concept_id=c.id AND s.mid_frame_url IS NOT NULL ORDER BY s.ord LIMIT 1) thumb
      FROM concepts c ORDER BY c.updated_at DESC`).all() as never;
  },
  get(id: string) { return db.prepare(`SELECT * FROM concepts WHERE id=?`).get(id) as Concept | undefined; },
  create(c: Partial<Concept> & { title: string }) {
    const id = newId();
    db.prepare(`INSERT INTO concepts (id,title,original_prompt,style,style_bible,target_duration,shot_seconds,aspect,status)
      VALUES (@id,@title,@original_prompt,@style,@style_bible,@target_duration,@shot_seconds,@aspect,@status)`).run({
      id, title: c.title, original_prompt: c.original_prompt ?? "", style: c.style ?? "", style_bible: c.style_bible ?? "",
      target_duration: c.target_duration ?? 600, shot_seconds: c.shot_seconds ?? 10, aspect: c.aspect ?? "16:9", status: c.status ?? "draft",
    });
    return this.get(id)!;
  },
  update(id: string, patch: Partial<Concept>) {
    const allowed = ["title", "original_prompt", "style", "style_bible", "target_duration", "shot_seconds", "aspect", "status"] as const;
    const keys = allowed.filter((k) => k in patch);
    if (keys.length) db.prepare(`UPDATE concepts SET ${keys.map((k) => `${k}=@${k}`).join(",")}, updated_at=datetime('now') WHERE id=@id`).run({ ...pick(patch, keys), id });
    return this.get(id);
  },
  touch(id: string) { db.prepare(`UPDATE concepts SET updated_at=datetime('now') WHERE id=?`).run(id); },
  remove(id: string) { db.prepare(`DELETE FROM concepts WHERE id=?`).run(id); },
};

// ---------- shots ----------
export const shots = {
  byConcept(conceptId: string) { return db.prepare(`SELECT * FROM shots WHERE concept_id=? ORDER BY ord`).all(conceptId) as Shot[]; },
  get(id: string) { return db.prepare(`SELECT * FROM shots WHERE id=?`).get(id) as Shot | undefined; },
  create(s: Partial<Shot> & { concept_id: string }) {
    const id = newId();
    const ord = s.ord ?? ((db.prepare(`SELECT COALESCE(MAX(ord),-1)+1 n FROM shots WHERE concept_id=?`).get(s.concept_id) as { n: number }).n);
    db.prepare(`INSERT INTO shots (id,concept_id,ord,duration_seconds,narrative,camera_notes,notes,compact_code,transition)
      VALUES (@id,@concept_id,@ord,@duration_seconds,@narrative,@camera_notes,@notes,@compact_code,@transition)`).run({
      id, concept_id: s.concept_id, ord, duration_seconds: s.duration_seconds ?? 10, narrative: s.narrative ?? "",
      camera_notes: s.camera_notes ?? "", notes: s.notes ?? "", compact_code: s.compact_code ?? "", transition: s.transition ?? "dissolve",
    });
    concepts.touch(s.concept_id);
    return this.get(id)!;
  },
  update(id: string, patch: Partial<Shot>) {
    const allowed = ["duration_seconds", "narrative", "camera_notes", "notes", "compact_code", "start_frame_url", "mid_frame_url", "end_frame_url", "rendered_code", "transition", "status", "ai_status", "ai_error", "ord"] as const;
    const keys = allowed.filter((k) => k in patch);
    if (keys.length) db.prepare(`UPDATE shots SET ${keys.map((k) => `${k}=@${k}`).join(",")}, updated_at=datetime('now') WHERE id=@id`).run({ ...pick(patch, keys), id });
    const s = this.get(id);
    if (s) concepts.touch(s.concept_id);
    return s;
  },
  remove(id: string) {
    const s = this.get(id);
    db.prepare(`DELETE FROM shots WHERE id=?`).run(id);
    if (s) this.reorder(s.concept_id, this.byConcept(s.concept_id).map((x) => x.id));
  },
  reorder(conceptId: string, ids: string[]) {
    const st = db.prepare(`UPDATE shots SET ord=? WHERE id=? AND concept_id=?`);
    db.transaction(() => ids.forEach((id, i) => st.run(i, id, conceptId)))();
    concepts.touch(conceptId);
  },
};

export const versions = {
  list(shotId: string) { return db.prepare(`SELECT * FROM shot_versions WHERE shot_id=? ORDER BY created_at DESC, rowid DESC LIMIT 50`).all(shotId) as ShotVersion[]; },
  get(id: string) { return db.prepare(`SELECT * FROM shot_versions WHERE id=?`).get(id) as ShotVersion | undefined; },
  snapshot(shot: Shot, label: string) {
    const last = db.prepare(`SELECT * FROM shot_versions WHERE shot_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(shot.id) as ShotVersion | undefined;
    if (last && last.compact_code === shot.compact_code && last.narrative === shot.narrative && last.camera_notes === shot.camera_notes) return last;
    const id = newId();
    db.prepare(`INSERT INTO shot_versions (id,shot_id,label,narrative,compact_code,camera_notes,frames) VALUES (?,?,?,?,?,?,?)`).run(
      id, shot.id, label, shot.narrative, shot.compact_code, shot.camera_notes,
      JSON.stringify({ start: shot.start_frame_url, mid: shot.mid_frame_url, end: shot.end_frame_url }),
    );
    return this.get(id)!;
  },
};

export const videos = {
  byConcept(conceptId: string) { return db.prepare(`SELECT * FROM generated_videos WHERE concept_id=? ORDER BY created_at DESC, rowid DESC`).all(conceptId) as GeneratedVideo[]; },
  get(id: string) { return db.prepare(`SELECT * FROM generated_videos WHERE id=?`).get(id) as GeneratedVideo | undefined; },
  create(v: Pick<GeneratedVideo, "concept_id" | "type" | "provider"> & Partial<GeneratedVideo>) {
    const id = newId();
    db.prepare(`INSERT INTO generated_videos (id,concept_id,shot_id,type,provider,model,generation_params,status,batch_id)
      VALUES (@id,@concept_id,@shot_id,@type,@provider,@model,@generation_params,'queued',@batch_id)`).run({
      id, concept_id: v.concept_id, shot_id: v.shot_id ?? null, type: v.type, provider: v.provider, model: v.model ?? "",
      generation_params: v.generation_params ?? "{}", batch_id: v.batch_id ?? null,
    });
    return this.get(id)!;
  },
  update(id: string, patch: Partial<GeneratedVideo>) {
    const allowed = ["video_url", "request_url", "generation_params", "status", "progress", "error", "model", "attempts"] as const;
    const keys = allowed.filter((k) => k in patch);
    if (keys.length) db.prepare(`UPDATE generated_videos SET ${keys.map((k) => `${k}=@${k}`).join(",")}, updated_at=datetime('now') WHERE id=@id`).run({ ...pick(patch, keys), id });
    return this.get(id);
  },
  remove(id: string) { db.prepare(`DELETE FROM generated_videos WHERE id=?`).run(id); },
  active() { return db.prepare(`SELECT * FROM generated_videos WHERE status IN ('queued','running') ORDER BY created_at`).all() as GeneratedVideo[]; },
};

export interface VideoSegment {
  id: string; job_id: string; idx: number; t0: number; t1: number;
  status: "pending" | "submitted" | "done" | "error"; remote: string; out_path: string | null; remote_url: string | null;
  error: string | null; attempts: number; updated_at: string;
}
export const segments = {
  byJob(jobId: string) { return db.prepare(`SELECT * FROM video_segments WHERE job_id=? ORDER BY idx`).all(jobId) as VideoSegment[]; },
  ensure(jobId: string, idx: number, t0: number, t1: number): VideoSegment {
    db.prepare(`INSERT OR IGNORE INTO video_segments (id,job_id,idx,t0,t1) VALUES (?,?,?,?,?)`).run(newId(), jobId, idx, t0, t1);
    return db.prepare(`SELECT * FROM video_segments WHERE job_id=? AND idx=?`).get(jobId, idx) as VideoSegment;
  },
  update(id: string, patch: Partial<VideoSegment>) {
    const allowed = ["status", "remote", "out_path", "remote_url", "error", "attempts"] as const;
    const keys = allowed.filter((k) => k in patch);
    if (keys.length) db.prepare(`UPDATE video_segments SET ${keys.map((k) => `${k}=@${k}`).join(",")}, updated_at=datetime('now') WHERE id=@id`).run({ ...pick(patch, keys), id });
  },
  /** done/total per job, for a list of job ids */
  summary(jobIds: string[]): Record<string, { done: number; total: number }> {
    if (!jobIds.length) return {};
    const rows = db.prepare(`SELECT job_id, SUM(status='done') done, COUNT(*) total FROM video_segments WHERE job_id IN (${jobIds.map(() => "?").join(",")}) GROUP BY job_id`).all(...jobIds) as { job_id: string; done: number; total: number }[];
    return Object.fromEntries(rows.map((r) => [r.job_id, { done: r.done, total: r.total }]));
  },
};

export const settings = {
  all(): Record<string, string> {
    return Object.fromEntries((db.prepare(`SELECT key,value FROM settings`).all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
  },
  get(key: string): string | undefined { return (db.prepare(`SELECT value FROM settings WHERE key=?`).get(key) as { value: string } | undefined)?.value; },
  set(key: string, value: string) { db.prepare(`INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(key, value); },
};

function pick<T extends object, K extends keyof T>(o: T, keys: readonly K[]) {
  const r = {} as Pick<T, K>;
  for (const k of keys) r[k] = o[k];
  return r;
}
