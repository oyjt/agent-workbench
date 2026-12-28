import type { DatabaseSync } from 'node:sqlite'

/** 当前数据库格式；不迁移旧项目数据，也不覆盖旧文件。 */
export function initializeSchema(db: DatabaseSync) {
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE')
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    if (
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").get() &&
      version !== 1
    ) {
      throw Error('数据目录使用旧版数据库，请选择新数据目录；旧文件未修改')
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions(
        id TEXT PRIMARY KEY,scope TEXT NOT NULL,profile TEXT,workspace TEXT,
        title TEXT NOT NULL DEFAULT '新对话',pinned INTEGER NOT NULL DEFAULT 0,archived INTEGER NOT NULL DEFAULT 0,
        parent_session TEXT,parent_message INTEGER,messages TEXT NOT NULL DEFAULT '[]',created INTEGER NOT NULL,updated INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS session_list ON sessions(archived,pinned DESC,updated DESC);
      CREATE INDEX IF NOT EXISTS session_lineage ON sessions(parent_session,created,id);
      CREATE TABLE IF NOT EXISTS session_presets(
        session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, preset TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session_model_bindings(
        session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        safety_scope TEXT NOT NULL, service_scope TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_runs(
        id TEXT PRIMARY KEY,session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,status TEXT NOT NULL,
        messages TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,owner TEXT,pid INTEGER,created INTEGER NOT NULL,updated INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS active_chat ON chat_runs(session) WHERE status IN ('running','awaiting','paused','reconcile');
      CREATE TABLE IF NOT EXISTS chat_approvals(
        run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,id TEXT NOT NULL,call_id TEXT NOT NULL,tool TEXT NOT NULL,input TEXT NOT NULL,
        decision INTEGER,answer TEXT,consumed INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(run,id)
      );
      CREATE TABLE IF NOT EXISTS file_changes(
        run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,call_id TEXT NOT NULL,approval_id TEXT NOT NULL,
        input_hash TEXT NOT NULL,proposal TEXT,invalidated INTEGER NOT NULL DEFAULT 0,applied INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(run,call_id),FOREIGN KEY(run,approval_id) REFERENCES chat_approvals(run,id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS run_git_reviews(
        run TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,
        baseline TEXT NOT NULL,latest TEXT,status TEXT NOT NULL,pending_jobs INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS model_calls(
        run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,attempt INTEGER NOT NULL,call_id TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,
        started INTEGER NOT NULL,tool_count INTEGER NOT NULL,status TEXT NOT NULL,usage TEXT,tool_manifest TEXT,tool_delta TEXT,PRIMARY KEY(run,attempt,call_id)
      );
      CREATE TABLE IF NOT EXISTS session_context(session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_context(run TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS context_archives(session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,id TEXT NOT NULL,content TEXT NOT NULL,PRIMARY KEY(session,id));
      CREATE TABLE IF NOT EXISTS context_snapshots(session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,source_count INTEGER NOT NULL,source_hash TEXT NOT NULL,messages TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS context_changes(id INTEGER PRIMARY KEY AUTOINCREMENT,session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,created INTEGER NOT NULL,detail TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_events(
        id INTEGER PRIMARY KEY AUTOINCREMENT,run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,type TEXT NOT NULL,created INTEGER NOT NULL,data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS run_events_run_id ON run_events(run,id);
      CREATE TABLE IF NOT EXISTS run_plans(run TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,items TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_verification(run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,id TEXT NOT NULL,condition TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,evidence TEXT,checked INTEGER,PRIMARY KEY(run,id));
      CREATE TABLE IF NOT EXISTS run_children(parent TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS background_jobs(id TEXT PRIMARY KEY,session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,name TEXT NOT NULL,status TEXT NOT NULL,owner TEXT NOT NULL,pid INTEGER NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,output TEXT);
      CREATE TABLE IF NOT EXISTS artifacts(
        id TEXT PRIMARY KEY,session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        origin_run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
        name TEXT NOT NULL,content TEXT NOT NULL,version INTEGER NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,
        UNIQUE(session,name)
      );
      CREATE TABLE IF NOT EXISTS artifact_versions(
        artifact TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK(version>0),content TEXT NOT NULL CHECK(typeof(content)='text'),updated INTEGER NOT NULL,
        PRIMARY KEY(artifact,version)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memories USING fts5(id UNINDEXED,scope UNINDEXED,text,created UNINDEXED,tokenize='trigram');
      CREATE TABLE IF NOT EXISTS memory_metadata(
        id TEXT PRIMARY KEY,source_session TEXT,edited_session TEXT,updated INTEGER NOT NULL,version INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memory_suggestion_sources(
        id TEXT PRIMARY KEY REFERENCES memory_metadata(id) ON DELETE CASCADE,
        source_hash TEXT NOT NULL UNIQUE,message_index INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tool_timings(
        run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,attempt INTEGER NOT NULL,call_id TEXT NOT NULL,
        tool TEXT NOT NULL,started INTEGER NOT NULL,status TEXT NOT NULL,duration INTEGER,
        PRIMARY KEY(run,attempt,call_id)
      );
      CREATE TABLE IF NOT EXISTS effects(
        run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,call_id TEXT NOT NULL,tool TEXT NOT NULL,input_hash TEXT NOT NULL,status TEXT NOT NULL,output TEXT,
        PRIMARY KEY(run,call_id)
      );
    `)
    db.exec('PRAGMA user_version=1; COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    db.close()
    throw error
  }
  db.exec('PRAGMA journal_mode=WAL')
}
