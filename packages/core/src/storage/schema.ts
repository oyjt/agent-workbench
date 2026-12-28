import type { DatabaseSync } from 'node:sqlite'

/** 当前数据库格式；不迁移旧项目数据，也不覆盖旧文件。 */
export function initializeSchema(db: DatabaseSync) {
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE')
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    if (
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").get() &&
      version !== 2
    ) {
      throw Error('数据目录使用旧版数据库，请显式设置 AGENT_DATA_DIR 选择新数据目录；旧文件未修改')
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions(
        id TEXT PRIMARY KEY,scope TEXT NOT NULL,profile TEXT,workspace TEXT,
        title TEXT NOT NULL DEFAULT '新对话',pinned INTEGER NOT NULL DEFAULT 0,archived INTEGER NOT NULL DEFAULT 0,
        parent_session TEXT,parent_message INTEGER,messages TEXT NOT NULL DEFAULT '[]',created INTEGER NOT NULL,updated INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS session_list ON sessions(archived,pinned DESC,updated DESC);
      -- 派生展示索引，不是模型历史或运行账本。与权威消息在同一事务更新。
      CREATE TABLE IF NOT EXISTS history_views(
        session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, view TEXT NOT NULL,
        total INTEGER NOT NULL,last_answer INTEGER NOT NULL,last_user INTEGER,last_assistant_raw INTEGER NOT NULL,
        has_attachments INTEGER NOT NULL, PRIMARY KEY(session,view)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS history_entries(
        session TEXT NOT NULL,view TEXT NOT NULL,ordinal INTEGER NOT NULL,entry_json TEXT NOT NULL,
        attachments_json TEXT,search_text TEXT,global_search_text TEXT,search_role TEXT,raw_index INTEGER,
        locator TEXT,cursor TEXT NOT NULL,row_hash TEXT NOT NULL,reasoning_key TEXT,
        PRIMARY KEY(session,view,ordinal),FOREIGN KEY(session,view) REFERENCES history_views(session,view) ON DELETE CASCADE
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS history_locators ON history_entries(session,view,locator,ordinal);
      CREATE INDEX IF NOT EXISTS history_reasoning_keys ON history_entries(view,reasoning_key) WHERE reasoning_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS history_raw_positions ON history_entries(session,view,raw_index,ordinal) WHERE raw_index IS NOT NULL;
      CREATE INDEX IF NOT EXISTS history_attachments ON history_entries(session,view,ordinal) WHERE attachments_json IS NOT NULL;
      CREATE INDEX IF NOT EXISTS history_search ON history_entries(session,view,ordinal) WHERE search_text IS NOT NULL;
      CREATE INDEX IF NOT EXISTS history_global_search ON history_entries(session,view,ordinal) WHERE global_search_text IS NOT NULL;
      CREATE TABLE IF NOT EXISTS history_outputs(
        session TEXT NOT NULL,view TEXT NOT NULL,ordinal INTEGER NOT NULL,output_json TEXT NOT NULL,output_ref TEXT NOT NULL,
        PRIMARY KEY(session,view,ordinal),FOREIGN KEY(session,view,ordinal) REFERENCES history_entries(session,view,ordinal) ON DELETE CASCADE
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS history_user_keys(
        session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,raw_index INTEGER NOT NULL,question_hash TEXT NOT NULL,
        PRIMARY KEY(session,raw_index)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS history_run_bounds(
        run TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,after_user INTEGER NOT NULL,after_message INTEGER NOT NULL
      ) WITHOUT ROWID;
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
    db.exec('PRAGMA user_version=2; COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    db.close()
    throw error
  }
  db.exec('PRAGMA journal_mode=WAL')
}
