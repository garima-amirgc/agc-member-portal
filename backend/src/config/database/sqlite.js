const path = require("path");
const fs = require("fs");

const backendRoot = path.join(__dirname, "..", "..", "..");
const envDb = process.env.DB_PATH != null ? String(process.env.DB_PATH).trim() : "";
const dbPath = envDb
  ? path.isAbsolute(envDb)
    ? envDb
    : path.resolve(backendRoot, envDb.replace(/^\.\/+/, ""))
  : path.join(backendRoot, "lms.sqlite");

let rawDb = null;

function persist() {
  if (!rawDb) return;
  const data = rawDb.export();
  fs.writeFileSync(dbPath, Buffer.from(data));
}

function bindParams(params) {
  return params.map((p) => (p === undefined ? null : p));
}

function createDbInterface() {
  return {
    prepare(sql) {
      return {
        get(...params) {
          return Promise.resolve(
            (() => {
              const stmt = rawDb.prepare(sql);
              try {
                if (params.length) stmt.bind(bindParams(params));
                if (!stmt.step()) return undefined;
                return stmt.getAsObject();
              } finally {
                stmt.free();
              }
            })()
          );
        },
        all(...params) {
          return Promise.resolve(
            (() => {
              const stmt = rawDb.prepare(sql);
              try {
                if (params.length) stmt.bind(bindParams(params));
                const rows = [];
                while (stmt.step()) rows.push(stmt.getAsObject());
                return rows;
              } finally {
                stmt.free();
              }
            })()
          );
        },
        run(...params) {
          return Promise.resolve(
            (() => {
              const stmt = rawDb.prepare(sql);
              try {
                if (params.length) stmt.bind(bindParams(params));
                stmt.step();
              } finally {
                stmt.free();
              }
              let lastInsertRowid = 0;
              const idStmt = rawDb.prepare("SELECT last_insert_rowid() AS id");
              try {
                if (idStmt.step()) {
                  const o = idStmt.getAsObject();
                  lastInsertRowid = Number(o.id) || 0;
                }
              } finally {
                idStmt.free();
              }
              persist();
              return { lastInsertRowid };
            })()
          );
        },
      };
    },
    exec(sql) {
      return Promise.resolve(
        (() => {
          rawDb.exec(sql);
          persist();
        })()
      );
    },
  };
}

const db = createDbInterface();

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('Admin','Manager','Employee')),
    business_unit TEXT NOT NULL CHECK(business_unit IN ('AGC','AQM','SCF','ASP')),
    manager_id INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    designation TEXT,
    FOREIGN KEY(manager_id) REFERENCES users(id)
  );

  -- Allows users to belong to multiple facilities (business units).
  -- Admins can update this; the app uses this table for course access/assignment.
  CREATE TABLE IF NOT EXISTS user_facilities (
    user_id INTEGER NOT NULL,
    business_unit TEXT NOT NULL CHECK(business_unit IN ('AGC','AQM','SCF','ASP')),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(user_id, business_unit)
  );

  CREATE TABLE IF NOT EXISTS user_departments (
    user_id INTEGER NOT NULL,
    department TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(user_id, department)
  );

  CREATE TABLE IF NOT EXISTS courses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    business_unit TEXT NOT NULL CHECK(business_unit IN ('AGC','AQM','SCF','ASP')),
    created_by INTEGER NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(created_by) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS lessons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    video_url TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    video_uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    course_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','in_progress','completed')),
    progress INTEGER NOT NULL DEFAULT 0,
    last_watched_lesson INTEGER,
    completed_at TEXT,
    assigned_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, course_id),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE CASCADE,
    FOREIGN KEY(last_watched_lesson) REFERENCES lessons(id)
  );

  CREATE TABLE IF NOT EXISTS lesson_completions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    assignment_id INTEGER NOT NULL,
    lesson_id INTEGER NOT NULL,
    completed_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(assignment_id, lesson_id),
    FOREIGN KEY(assignment_id) REFERENCES assignments(id) ON DELETE CASCADE,
    FOREIGN KEY(lesson_id) REFERENCES lessons(id) ON DELETE CASCADE
  );

  -- Persistent manager notifications for course completions.
  CREATE TABLE IF NOT EXISTS manager_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    manager_id INTEGER NOT NULL,
    employee_id INTEGER NOT NULL,
    course_id INTEGER NOT NULL,
    course_title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','dismissed')),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    dismissed_at TEXT,
    FOREIGN KEY(manager_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(employee_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE CASCADE,
    UNIQUE(manager_id, employee_id, course_id)
  );

  CREATE TABLE IF NOT EXISTS manager_all_training_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    manager_id INTEGER NOT NULL,
    employee_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','dismissed')),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    dismissed_at TEXT,
    FOREIGN KEY(manager_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(employee_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(manager_id, employee_id)
  );

  -- One row per ADP time-off event notification (pending/approved/cancelled)
  -- a manager hasn't dismissed yet — see adpTimeOffEvents.service.js. Drives
  -- the "Team" sidebar badge and the "New time off requests" panel on the
  -- Team time off board. adp_event_id is globally unique so re-polling ADP
  -- (or a delete-from-queue failure leaving a message to be re-fetched)
  -- can never insert the same event twice.
  CREATE TABLE IF NOT EXISTS manager_timeoff_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    manager_id INTEGER NOT NULL,
    employee_id INTEGER NOT NULL,
    adp_event_id TEXT NOT NULL UNIQUE,
    event_kind TEXT NOT NULL DEFAULT 'pending' CHECK(event_kind IN ('pending','approved','cancelled','other')),
    policy_name TEXT,
    start_date TEXT,
    end_date TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','dismissed')),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    dismissed_at TEXT,
    FOREIGN KEY(manager_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(employee_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS employee_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'all_training_complete',
    title TEXT NOT NULL,
    message TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','dismissed')),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    dismissed_at TEXT,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS all_training_milestones (
    employee_id INTEGER PRIMARY KEY,
    assignment_count INTEGER NOT NULL,
    notified_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(employee_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- Leave requests: employee -> assigned manager (users.manager_id).
  CREATE TABLE IF NOT EXISTS leave_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL,
    manager_id INTEGER NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    reason TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    decided_at TEXT,
    FOREIGN KEY(employee_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(manager_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- ADP time off — synced periodically (see adpTimeOffSync.service.js) so
  -- the Team Time Off board reads from here instead of calling ADP live
  -- on every page load. One row per (employee, ADP time-off policy).
  CREATE TABLE IF NOT EXISTS adp_time_off_balances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    policy_code TEXT,
    policy_name TEXT,
    entitlement REAL,
    carried_over REAL,
    used REAL,
    scheduled REAL,
    available REAL,
    synced_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(user_id, policy_code)
  );

  -- One row per (employee, ADP time-off request). ADP only ever returns
  -- approved requests, so there's no pending/rejected status here.
  CREATE TABLE IF NOT EXISTS adp_time_off_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    adp_request_id TEXT NOT NULL,
    policy_code TEXT,
    policy_name TEXT,
    start_date TEXT,
    end_date TEXT,
    hours REAL,
    status TEXT,
    synced_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(user_id, adp_request_id)
  );

  -- Employee of the Month (home page spotlight).
  CREATE TABLE IF NOT EXISTS employee_of_month (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    manual_name TEXT,
    facility TEXT,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL CHECK(month >= 1 AND month <= 12),
    citation TEXT,
    image_url TEXT,
    published INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS leadership_updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    link_url TEXT,
    image_url TEXT,
    facility TEXT,
    published INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS new_hires (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    link_url TEXT,
    image_url TEXT,
    published INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS portal_settings (
    setting_key TEXT PRIMARY KEY,
    setting_value TEXT NOT NULL,
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS customer_wins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    link_url TEXT,
    image_url TEXT,
    facility TEXT,
    published INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS community_involvement (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    link_url TEXT,
    image_url TEXT,
    facility TEXT,
    published INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS company_content_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    section TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    file_url TEXT,
    link_url TEXT,
    published INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT,
    file_uploaded_at TEXT,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  -- Admin-managed events shown on facility pages (Upcoming).
  CREATE TABLE IF NOT EXISTS facility_upcoming (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_unit TEXT NOT NULL CHECK(business_unit IN ('AGC','AQM','SCF','ASP')),
    title TEXT NOT NULL,
    detail TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  -- Admin-managed birthday directory (shown in the below-nav strip for all users).
  CREATE TABLE IF NOT EXISTS birthday_list (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    company_name TEXT NOT NULL,
    department TEXT NOT NULL,
    dob TEXT NOT NULL, -- YYYY-MM-DD
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  -- Admin-managed embedded reports (e.g. Power BI) shown under /reports in the portal.
  -- business_units is JSON (e.g. ["AGC","AQM"]) to control visibility by facility.
  CREATE TABLE IF NOT EXISTS embedded_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    business_units TEXT NOT NULL, -- JSON array string
    embed_src TEXT NOT NULL, -- iframe src URL only (safer than storing raw HTML)
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  -- Optional per-report access allowlist. If a report has any rows here,
  -- only the listed users can see it (in addition to facility filtering).
  CREATE TABLE IF NOT EXISTS report_access_users (
    report_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(report_id) REFERENCES embedded_reports(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(report_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS engagement_calendar (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    year INTEGER NOT NULL UNIQUE,
    data_json TEXT NOT NULL,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  -- Admin-managed calendar events (holidays / activities / other) shown in the portal calendar.
  CREATE TABLE IF NOT EXISTS calendar_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'holiday', -- holiday | activity | other
    start_date TEXT NOT NULL, -- YYYY-MM-DD (local calendar date)
    end_date TEXT, -- optional YYYY-MM-DD (inclusive)
    color TEXT, -- optional hex or CSS color (used by UI chips)
    notes TEXT,
    created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  -- Admin-configured poll/feedback popup (definition JSON) + per-user submissions (answers JSON).
  CREATE TABLE IF NOT EXISTS polls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    poll_json TEXT NOT NULL, -- JSON definition (questions, types, etc.)
    active INTEGER NOT NULL DEFAULT 0,
    start_at TEXT, -- ISO datetime; popup appears at/after this time (optional)
    end_at TEXT, -- ISO datetime; popup disappears after this time (optional)
    banner_image_url TEXT, -- optional URL or /uploads/... path shown at top of popup
    is_anonymous INTEGER NOT NULL DEFAULT 0, -- 1 = submissions don't record who submitted
    limit_one_response INTEGER NOT NULL DEFAULT 1, -- 0 = a person can resubmit (replaces their prior answer)
    created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS poll_submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    poll_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    answers_json TEXT NOT NULL,
    submitted_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(poll_id) REFERENCES polls(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(poll_id, user_id)
  );

  -- Per-user member portal visits (legacy aggregate).
  CREATE TABLE IF NOT EXISTS portal_visits (
    user_id INTEGER PRIMARY KEY,
    visit_count INTEGER NOT NULL DEFAULT 0,
    last_visit_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- One row per home/dashboard open (used for weekly top-visitors leaderboard).
  CREATE TABLE IF NOT EXISTS portal_visit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    visited_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- Per-ticket chat messages (WhatsApp-style thread between requester and IT).
  CREATE TABLE IF NOT EXISTS ticket_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL,
    sender_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    sent_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(ticket_id) REFERENCES it_tickets(id) ON DELETE CASCADE,
    FOREIGN KEY(sender_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- Tracks the last message each user has read per ticket (for unread badge counts).
  CREATE TABLE IF NOT EXISTS ticket_message_reads (
    ticket_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    last_read_message_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (ticket_id, user_id),
    FOREIGN KEY(ticket_id) REFERENCES it_tickets(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- Social Committee: past events and winner announcements
  CREATE TABLE IF NOT EXISTS social_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    event_date TEXT,
    description TEXT,
    image_url TEXT,
    video_url TEXT,
    business_units TEXT DEFAULT '["AGC"]',
    published INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS social_winners (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    award TEXT,
    event_name TEXT,
    social_event_id INTEGER,
    image_url TEXT,
    business_unit TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(social_event_id) REFERENCES social_events(id) ON DELETE SET NULL,
    FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS social_event_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    social_event_id INTEGER NOT NULL,
    image_url TEXT NOT NULL,
    caption TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(social_event_id) REFERENCES social_events(id) ON DELETE CASCADE
  );
`;

async function initDb() {
  const initSqlJs = require("sql.js");
  const SQL = await initSqlJs();

  if (fs.existsSync(dbPath)) {
    const filebuffer = fs.readFileSync(dbPath);
    rawDb = new SQL.Database(filebuffer);
  } else {
    rawDb = new SQL.Database();
  }

  rawDb.run("PRAGMA foreign_keys = ON");
  rawDb.exec(SCHEMA);

  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN profile_image_url TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE birthday_list ADD COLUMN company_name TEXT");
  } catch {
  }
  try {
    rawDb.exec("UPDATE birthday_list SET company_name = 'AGC University' WHERE company_name IS NULL OR TRIM(company_name) = ''");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE facility_upcoming ADD COLUMN start_at TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE facility_upcoming ADD COLUMN end_at TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE facility_upcoming ADD COLUMN published INTEGER DEFAULT 1");
  } catch {
  }
  try {
    const info = rawDb.exec("PRAGMA table_info(facility_upcoming)");
    const table = info && info[0];
    const nameIdx = table && table.columns ? table.columns.indexOf("name") : -1;
    const cols = table && table.values ? table.values : [];
    const hasPublished = nameIdx >= 0 && cols.some((row) => row[nameIdx] === "published");
    if (!hasPublished) {
      rawDb.exec("ALTER TABLE facility_upcoming ADD COLUMN published INTEGER DEFAULT 1");
    }
  } catch (e) {
    console.error("[db] facility_upcoming published column:", e.message || e);
  }
  try {
    rawDb.exec("ALTER TABLE facility_upcoming ADD COLUMN image_url TEXT");
  } catch {
  }

  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS portal_visits (
        user_id INTEGER PRIMARY KEY,
        visit_count INTEGER NOT NULL DEFAULT 0,
        last_visit_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      );
    `);
  } catch (e) {
    console.error("[db] portal_visits table:", e.message || e);
  }
  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS portal_visit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        visited_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_portal_visit_log_visited_at ON portal_visit_log (visited_at);
      CREATE INDEX IF NOT EXISTS idx_portal_visit_log_user_id ON portal_visit_log (user_id);
    `);
  } catch (e) {
    console.error("[db] portal_visit_log table:", e.message || e);
  }
  try {
    const info2 = rawDb.exec("PRAGMA table_info(facility_upcoming)");
    const table2 = info2 && info2[0];
    const nameIdx2 = table2 && table2.columns ? table2.columns.indexOf("name") : -1;
    const cols2 = table2 && table2.values ? table2.values : [];
    const hasImageUrl = nameIdx2 >= 0 && cols2.some((row) => row[nameIdx2] === "image_url");
    if (!hasImageUrl) {
      rawDb.exec("ALTER TABLE facility_upcoming ADD COLUMN image_url TEXT");
    }
  } catch (e) {
    console.error("[db] facility_upcoming image_url column:", e.message || e);
  }
  try {
    rawDb.exec("ALTER TABLE facility_upcoming ADD COLUMN show_from_at TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE facility_upcoming ADD COLUMN event_at TEXT");
  } catch {
  }
  try {
    rawDb.exec(`
      UPDATE facility_upcoming
      SET event_at = start_at
      WHERE (event_at IS NULL OR TRIM(IFNULL(event_at, '')) = '')
        AND start_at IS NOT NULL AND TRIM(IFNULL(start_at, '')) != ''
    `);
  } catch (e) {
    console.error("[db] facility_upcoming event_at backfill:", e.message || e);
  }
  try {
    rawDb.exec("ALTER TABLE facility_upcoming ADD COLUMN business_units TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE facility_upcoming ADD COLUMN posted_by TEXT");
  } catch {
  }
  try {
    const sel = rawDb.prepare(
      `SELECT id, business_unit FROM facility_upcoming
       WHERE business_units IS NULL OR TRIM(IFNULL(business_units, '')) = ''`
    );
    const needsBackfill = [];
    while (sel.step()) needsBackfill.push(sel.getAsObject());
    sel.free();
    for (const r of needsBackfill) {
      const bu = r.business_unit != null ? String(r.business_unit).trim() : "AGC";
      const json = JSON.stringify([bu]);
      const upd = rawDb.prepare("UPDATE facility_upcoming SET business_units = ? WHERE id = ?");
      try {
        upd.bind(bindParams([json, r.id]));
        upd.step();
      } finally {
        upd.free();
      }
    }
  } catch (e) {
    console.error("[db] facility_upcoming business_units backfill:", e.message || e);
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN department TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN designation TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN invite_token_hash TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN invite_expires_at TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN password_reset_token_hash TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN password_reset_expires_at TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN birth_month INTEGER");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN birth_day INTEGER");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN join_month INTEGER");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN join_day INTEGER");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN join_year INTEGER");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN phone TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN address TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN admin_grants TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN adp_associate_oid TEXT");
  } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_worker_id TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_job_title TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_department TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_work_phone TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_work_email TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_work_location TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_employment_type TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_employment_status TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_home_address TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_birth_date TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_hire_date TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE users ADD COLUMN adp_synced_at TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE courses ADD COLUMN department TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE facility_upcoming ADD COLUMN event_end_at TEXT"); } catch {}
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN facility_university_only INTEGER NOT NULL DEFAULT 0");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN is_new_hire INTEGER NOT NULL DEFAULT 0");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN new_hire_marked_at TEXT");
  } catch {
  }
  // Master Calendar delegated-edit access (SLT Tracker v2): a JSON array of
  // other users' ids whose Master Calendar events this user may edit/delete
  // even without the full slt_edit/cfo grant — assigned by a full admin from
  // the Manage Users screen. See adminGrants.js's
  // parseCalendarEditDelegatesColumn/sanitizeCalendarEditDelegatesPayload and
  // sltCalendar.service.js's authorization check.
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN calendar_edit_delegates TEXT");
  } catch {
  }

  // 90 Day Commitments delegated-edit access — same mechanism as Master
  // Calendar's calendar_edit_delegates just above, but a SEPARATE column/
  // list: being delegated on someone's calendar does not imply being
  // delegated on their commitments, or vice versa — an admin grants each
  // independently on the Manage Users screen. See adminGrants.js's
  // parseCommitmentEditDelegatesColumn/sanitizeCommitmentEditDelegatesPayload
  // and cfo.routes.js's canEditCommitment().
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN commitment_edit_delegates TEXT");
  } catch {
  }

  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS employee_of_month (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        manual_name TEXT,
        facility TEXT,
        year INTEGER NOT NULL,
        month INTEGER NOT NULL CHECK(month >= 1 AND month <= 12),
        citation TEXT,
        image_url TEXT,
        published INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
      );
    `);
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE employee_of_month ADD COLUMN image_url TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE employee_of_month ADD COLUMN manual_name TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE employee_of_month ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE employee_of_month ADD COLUMN facility TEXT");
  } catch {
  }
  try {
    rawDb.exec("UPDATE employee_of_month SET sort_order = id WHERE COALESCE(sort_order, 0) = 0");
  } catch {
  }
  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS leadership_updates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        link_url TEXT,
        image_url TEXT,
        published INTEGER NOT NULL DEFAULT 1,
        created_by INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT,
        FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
      );
    `);
  } catch {
  }
  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS new_hires (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        link_url TEXT,
        image_url TEXT,
        published INTEGER NOT NULL DEFAULT 1,
        created_by INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT,
        FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
      );
    `);
  } catch {
  }

  try {
    rawDb.exec("ALTER TABLE leadership_updates ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE new_hires ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE leadership_updates ADD COLUMN facility TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE leadership_updates ADD COLUMN post_type TEXT NOT NULL DEFAULT 'leadership_update'");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE customer_wins ADD COLUMN facility TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE community_involvement ADD COLUMN facility TEXT");
  } catch {
  }
  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS portal_settings (
        setting_key TEXT PRIMARY KEY,
        setting_value TEXT NOT NULL,
        updated_at TEXT
      );
    `);
  } catch {
  }
  try {
    const migrated = rawDb
      .prepare("SELECT 1 FROM portal_settings WHERE setting_key = 'eom_multi_per_month' LIMIT 1")
      .get();
    if (!migrated) {
      rawDb.exec(`
        CREATE TABLE employee_of_month__multi (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER,
          manual_name TEXT,
          facility TEXT,
          year INTEGER NOT NULL,
          month INTEGER NOT NULL CHECK(month >= 1 AND month <= 12),
          citation TEXT,
          image_url TEXT,
          published INTEGER NOT NULL DEFAULT 1,
          created_by INTEGER,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT,
          FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
        );
      `);
      rawDb.exec(`
        INSERT INTO employee_of_month__multi (
          id, user_id, manual_name, facility, year, month, citation, image_url, published, created_by, created_at, updated_at
        )
        SELECT id, user_id, manual_name, facility, year, month, citation, image_url, published, created_by, created_at, updated_at
        FROM employee_of_month;
      `);
      rawDb.exec("DROP TABLE employee_of_month");
      rawDb.exec("ALTER TABLE employee_of_month__multi RENAME TO employee_of_month");
      rawDb.exec(`
        INSERT INTO portal_settings (setting_key, setting_value, updated_at)
        VALUES ('eom_multi_per_month', '1', datetime('now'));
      `);
    }
  } catch {
  }
  try {
    const migrated = rawDb
      .prepare("SELECT 1 FROM portal_settings WHERE setting_key = 'eom_manual_entry' LIMIT 1")
      .get();
    if (!migrated) {
      rawDb.exec(`
        CREATE TABLE employee_of_month__manual (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER,
          manual_name TEXT,
          facility TEXT,
          year INTEGER NOT NULL,
          month INTEGER NOT NULL CHECK(month >= 1 AND month <= 12),
          citation TEXT,
          image_url TEXT,
          published INTEGER NOT NULL DEFAULT 1,
          created_by INTEGER,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT,
          FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
        );
      `);
      rawDb.exec(`
        INSERT INTO employee_of_month__manual (
          id, user_id, manual_name, facility, year, month, citation, image_url, published, created_by, created_at, updated_at
        )
        SELECT id, user_id, manual_name, facility, year, month, citation, image_url, published, created_by, created_at, updated_at
        FROM employee_of_month;
      `);
      rawDb.exec("DROP TABLE employee_of_month");
      rawDb.exec("ALTER TABLE employee_of_month__manual RENAME TO employee_of_month");
      rawDb.exec(`
        INSERT INTO portal_settings (setting_key, setting_value, updated_at)
        VALUES ('eom_manual_entry', '1', datetime('now'));
      `);
    }
  } catch {
  }
  try {
    rawDb.exec("UPDATE leadership_updates SET sort_order = id WHERE COALESCE(sort_order, 0) = 0");
    rawDb.exec("UPDATE new_hires SET sort_order = id WHERE COALESCE(sort_order, 0) = 0");
    rawDb.exec("UPDATE customer_wins SET sort_order = id WHERE COALESCE(sort_order, 0) = 0");
    rawDb.exec("UPDATE community_involvement SET sort_order = id WHERE COALESCE(sort_order, 0) = 0");
  } catch {
  }
  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS customer_wins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        link_url TEXT,
        image_url TEXT,
        published INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT,
        FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
      );
    `);
  } catch {
  }
  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS community_involvement (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        link_url TEXT,
        image_url TEXT,
        published INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT,
        FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
      );
    `);
  } catch {
  }
  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS company_content_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        section TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        file_url TEXT,
        link_url TEXT,
        published INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT,
        file_uploaded_at TEXT,
        FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
      );
    `);
  } catch {
  }

  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS polls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        poll_json TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 0,
        start_at TEXT,
        end_at TEXT,
        banner_image_url TEXT,
        is_anonymous INTEGER NOT NULL DEFAULT 0,
        limit_one_response INTEGER NOT NULL DEFAULT 1,
        created_by INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
      );
    `);
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE polls ADD COLUMN start_at TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE polls ADD COLUMN end_at TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE polls ADD COLUMN banner_image_url TEXT");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE polls ADD COLUMN is_anonymous INTEGER NOT NULL DEFAULT 0");
  } catch {
  }
  try {
    rawDb.exec("ALTER TABLE polls ADD COLUMN limit_one_response INTEGER NOT NULL DEFAULT 1");
  } catch {
  }
  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS poll_submissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        poll_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        answers_json TEXT NOT NULL,
        submitted_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(poll_id) REFERENCES polls(id) ON DELETE CASCADE,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
        UNIQUE(poll_id, user_id)
      );
    `);
  } catch {
  }

  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS it_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','closed')),
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      closed_at TEXT,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  try {
    rawDb.exec("ALTER TABLE it_tickets ADD COLUMN assignee_id INTEGER REFERENCES users(id)");
  } catch {
  }

  try {
    rawDb.exec("ALTER TABLE it_tickets ADD COLUMN attachments TEXT");
  } catch {
  }

  try {
    rawDb.exec("ALTER TABLE it_tickets ADD COLUMN closed_at TEXT");
  } catch {
  }

  try {
    rawDb.exec("ALTER TABLE it_tickets ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium'");
  } catch {
  }

  try {
    rawDb.exec("UPDATE it_tickets SET priority = 'medium' WHERE priority IS NULL OR TRIM(priority) = ''");
  } catch {
  }

  try {
    rawDb.exec(
      "UPDATE it_tickets SET closed_at = updated_at WHERE status = 'closed' AND (closed_at IS NULL OR TRIM(COALESCE(closed_at, '')) = '')"
    );
  } catch {
  }

  try {
    rawDb.exec("UPDATE users SET department = 'Production' WHERE department IS NULL OR TRIM(department) = ''");
  } catch {
  }

  // Native, in-portal CFO Incident Reports — replaces editing the SharePoint
  // Excel workbook by hand. Submitting requires the incident_report_edit (or
  // cfo) admin grant; viewing requires incident_report_view, incident_report_edit,
  // or cfo. See cfoIncidents.service.js. The older SharePoint-Excel incident
  // data (cfoReports.service.js) is kept as read-only history alongside this.
  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS cfo_incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      facility TEXT NOT NULL CHECK(facility IN ('AQM','SCF','ASP')),
      department TEXT,
      incident_date TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'L1' CHECK(severity IN ('L1','L2','L3','L4')),
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','closed')),
      description TEXT NOT NULL,
      financial_impact TEXT,
      root_cause TEXT,
      corrective_action TEXT,
      preventive_action TEXT,
      reported_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      closed_at TEXT,
      attachments TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_cfo_incidents_facility ON cfo_incidents (facility);
    CREATE INDEX IF NOT EXISTS idx_cfo_incidents_status ON cfo_incidents (status);
  `);

  // Added after the table already existed on deployed databases — the
  // CREATE TABLE IF NOT EXISTS above only takes effect on a brand-new
  // install, same as the it_tickets.attachments column below.
  try {
    rawDb.exec("ALTER TABLE cfo_incidents ADD COLUMN attachments TEXT");
  } catch {
  }


  // The Action Tracker Executive Board (Action Register, Decision Queue,
  // Decision Register, 90-Day Commitments, Dashboard, Weekly Review) and
  // its tables — slt_action_items/slt_calendar_events/slt_decisions (legacy
  // v1), slt_actions/slt_action_status_history/slt_decision_queue/
  // slt_decision_register/slt_commitments/slt_commitment_checkins (v2), and
  // slt_import_batches/slt_import_raw_rows (import tracking) — used to be
  // created here. The whole feature was removed entirely by explicit
  // request ("completely remove this... delete everything related to
  // this"); see the DROP TABLE loop further down this file.
  //
  // slt_audit_log and slt_links are shared infrastructure
  // (sltAudit.service.js) that Master Calendar still uses, so they stay —
  // only their now-orphaned action/decision/commitment rows are purged
  // (same loop). slt_audit_log: one generic table for every field-level
  // change — who changed what, when, old value, new value. slt_links:
  // generic many-to-many relationships between any two SLT records.
  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS slt_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      field_name TEXT,
      old_value TEXT,
      new_value TEXT,
      changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      changed_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_slt_audit_log_entity ON slt_audit_log (entity_type, entity_id);

    CREATE TABLE IF NOT EXISTS slt_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_type TEXT NOT NULL CHECK(from_type IN ('action','decision_queue','decision_register','commitment','calendar')),
      from_id INTEGER NOT NULL,
      to_type TEXT NOT NULL CHECK(to_type IN ('action','decision_queue','decision_register','commitment','calendar')),
      to_id INTEGER NOT NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(from_type, from_id, to_type, to_id)
    );

    CREATE TABLE IF NOT EXISTS slt_calendar (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT UNIQUE,
      event_date_raw TEXT,
      is_text_date_range INTEGER NOT NULL DEFAULT 0,
      start_date TEXT,
      end_date TEXT,
      start_time TEXT,
      end_time TEXT,
      event_title TEXT NOT NULL,
      category TEXT,
      executives TEXT,
      owner_lead TEXT,
      executive_action_required TEXT,
      status TEXT,
      risk TEXT,
      last_reviewed_date TEXT,
      digital_calendar_eligible INTEGER NOT NULL DEFAULT 0,
      calendar_entry_title TEXT,
      deferred_return_date TEXT,
      prep_after_event_flag INTEGER NOT NULL DEFAULT 0,
      immutable_key TEXT UNIQUE,
      archived INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_slt_calendar_start_date ON slt_calendar (start_date);
    CREATE INDEX IF NOT EXISTS idx_slt_calendar_archived ON slt_calendar (archived);
  `);

  // SLT Tracker — Action Register. See the matching migration (same name,
  // same comment) in config/database/postgres.js for the full rationale —
  // column set mirrors the source workbook minus its computed columns,
  // archive-only soft delete, shared audit log with entityType "action".
  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS slt_action_register (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item TEXT NOT NULL,
      category TEXT,
      owner TEXT,
      next_action TEXT,
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'Not Started',
      priority TEXT NOT NULL DEFAULT 'Medium',
      risk_impact TEXT,
      strategic_objective TEXT,
      escalation_required TEXT NOT NULL DEFAULT 'No',
      financial_impact TEXT,
      asp_readiness_stream TEXT,
      blocker TEXT,
      notes TEXT,
      immutable_key TEXT UNIQUE,
      archived INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_slt_action_register_archived ON slt_action_register (archived);
    CREATE INDEX IF NOT EXISTS idx_slt_action_register_due_date ON slt_action_register (due_date);
  `);

  // SLT Tracker — "Decisions" tab — Decision Queue / Decision Register. See
  // the matching migration (same name, same comment) in
  // config/database/postgres.js for the full rationale — one table
  // replaces the source workbook's manual copy-between-two-sheets
  // workflow; a decision moves from Decision Queue to Decision Register
  // automatically once Status is Completed/Cancelled. Archive-only soft
  // delete, shared audit log with entityType "decision".
  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS slt_decision_register (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      decision_required TEXT NOT NULL,
      workstream TEXT,
      assigned_to TEXT,
      decision_deadline TEXT,
      recommendation TEXT,
      status TEXT NOT NULL DEFAULT 'Not Started',
      decision_type TEXT,
      ceo_cfo_attention TEXT,
      financial_impact TEXT,
      risk_impact TEXT,
      strategic_objective TEXT,
      decision_date TEXT,
      further_action_required TEXT NOT NULL DEFAULT 'No',
      context_input_required TEXT,
      owned_by TEXT,
      requested_by TEXT,
      date_raised TEXT,
      delay_impact_risk TEXT,
      blocker TEXT,
      notes TEXT,
      immutable_key TEXT UNIQUE,
      archived INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_slt_decision_register_archived ON slt_decision_register (archived);
    CREATE INDEX IF NOT EXISTS idx_slt_decision_register_deadline ON slt_decision_register (decision_deadline);
    CREATE INDEX IF NOT EXISTS idx_slt_decision_register_status ON slt_decision_register (status);
  `);

  // SLT Tracker — "90 Day Commitments" radio choice. See the matching
  // migration (same name, same comment) in config/database/postgres.js for
  // the full rationale, in particular why this table is deliberately named
  // slt_commitment_register rather than slt_commitments or
  // slt_commitment_checkins (both still in this file's own DROP-TABLE
  // cleanup list further below — reusing either name would reproduce the
  // exact silent-data-wipe-on-every-restart bug slt_decision_register hit).
  // Computed columns (Original/30-Day/60-Day/Current Due, Report Cue) are
  // derived server-side in sltCommitmentRegister.service.js's
  // mapCommitment(), not persisted. Archive-only soft delete, shared audit
  // log with entityType "commitment".
  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS slt_commitment_register (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      commitment TEXT NOT NULL,
      success_measure TEXT,
      owner TEXT,
      rag_status TEXT NOT NULL DEFAULT 'Not Started / At Risk',
      status_note TEXT,
      date_entered TEXT,
      date_assigned TEXT,
      checkin_30_notes TEXT,
      checkin_60_notes TEXT,
      checkin_90_update_dates TEXT,
      extension_approved_by TEXT,
      ext_approval_date TEXT,
      revised_due TEXT,
      delivered_on TEXT,
      completion_status TEXT NOT NULL DEFAULT 'Open',
      change_risk_next_step TEXT,
      immutable_key TEXT UNIQUE,
      archived INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_slt_commitment_register_archived ON slt_commitment_register (archived);
    CREATE INDEX IF NOT EXISTS idx_slt_commitment_register_completion ON slt_commitment_register (completion_status);
  `);

  try {
    rawDb.exec("ALTER TABLE courses ADD COLUMN resource_category TEXT");
  } catch {
  }

  try {
    rawDb.exec("ALTER TABLE lessons ADD COLUMN video_uploaded_at TEXT");
  } catch {
  }
  try {
    rawDb.exec(`
      UPDATE lessons
      SET video_uploaded_at = (
        SELECT c.created_at FROM courses c WHERE c.id = lessons.course_id
      )
      WHERE video_uploaded_at IS NULL OR TRIM(COALESCE(video_uploaded_at, '')) = ''
    `);
  } catch {
  }

  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS resource_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_unit TEXT NOT NULL CHECK(business_unit IN ('AGC','AQM','SCF','ASP')),
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      file_url TEXT NOT NULL,
      created_by INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      file_uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
    );
  `);

  try {
    rawDb.exec("ALTER TABLE resource_documents ADD COLUMN file_uploaded_at TEXT");
  } catch {
  }
  try {
    rawDb.exec(`
      UPDATE resource_documents
      SET file_uploaded_at = created_at
      WHERE file_uploaded_at IS NULL OR TRIM(COALESCE(file_uploaded_at, '')) = ''
    `);
  } catch {
  }

  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS resource_report_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_unit TEXT NOT NULL CHECK(business_unit IN ('AGC','AQM','SCF','ASP')),
      category TEXT NOT NULL DEFAULT 'it',
      title TEXT NOT NULL,
      link_url TEXT NOT NULL,
      description TEXT,
      created_by INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
    );
  `);

  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS resource_progress (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      business_unit TEXT NOT NULL CHECK(business_unit IN ('AGC','AQM','SCF','ASP')),
      category TEXT NOT NULL,
      resource_kind TEXT NOT NULL CHECK(resource_kind IN ('lesson','document')),
      resource_id INTEGER NOT NULL,
      completed_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, business_unit, category, resource_kind, resource_id),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  rawDb.exec(`
    INSERT OR IGNORE INTO user_facilities(user_id, business_unit)
    SELECT u.id, fac.business_unit
    FROM users u
    CROSS JOIN (
      SELECT 'AGC' AS business_unit
      UNION ALL SELECT 'AQM'
      UNION ALL SELECT 'SCF'
      UNION ALL SELECT 'ASP'
    ) fac
    WHERE u.role = 'Admin'
  `);

  rawDb.exec(
    "INSERT OR IGNORE INTO user_facilities(user_id, business_unit) SELECT id, business_unit FROM users"
  );

  rawDb.exec(`
    INSERT OR IGNORE INTO user_departments(user_id, department)
    SELECT u.id,
      CASE TRIM(COALESCE(u.department, ''))
        WHEN 'IT' THEN 'IT'
        WHEN 'Finance' THEN 'Finance'
        WHEN 'Sales' THEN 'Sales'
        WHEN 'Purchase' THEN 'Purchase'
        WHEN 'Safety' THEN 'Safety'
        WHEN 'Food Safety' THEN 'Safety'
        WHEN 'Production' THEN 'Production'
        ELSE 'Production'
      END
    FROM users u
    WHERE NOT EXISTS (SELECT 1 FROM user_departments ud WHERE ud.user_id = u.id)
  `);

  // Department name: "Safety" (2026-12-30). It was briefly renamed to
  // "Food Safety" and then reverted the same day. This puts back "Safety"
  // on any record the rename touched. Safe to run on every startup: once
  // nothing says 'Food Safety' in these columns it changes nothing.
  // (The SLT action/decision lists have their own, unrelated "Food Safety"
  // option in other tables; those are not touched.)
  for (const sql of [
    "UPDATE users SET department = 'Safety' WHERE department = 'Food Safety'",
    "UPDATE user_departments SET department = 'Safety' WHERE department = 'Food Safety' AND NOT EXISTS (SELECT 1 FROM user_departments x WHERE x.user_id = user_departments.user_id AND x.department = 'Safety')",
    "DELETE FROM user_departments WHERE department = 'Food Safety'",
    "UPDATE courses SET department = 'Safety' WHERE department = 'Food Safety'",
    "UPDATE department_training_templates SET department = 'Safety' WHERE department = 'Food Safety'",
    "UPDATE hr_newsfeed SET department = 'Safety' WHERE department = 'Food Safety'",
    "UPDATE facility_upcoming SET posted_by = 'Safety' WHERE posted_by = 'Food Safety'",
  ]) {
    try {
      rawDb.exec(sql);
    } catch (e) {
      // A table that doesn't exist yet on this database just has nothing to rename.
      if (!/no such table/i.test(e.message || "")) console.error("[sqlite] Safety department revert:", e.message);
    }
  }

  try {
    const cntRow = await db.prepare("SELECT COUNT(*) AS c FROM engagement_calendar").get();
    const n = Number(cntRow?.c ?? 0);
    if (!n) {
      const def = require("../../data/engagementCalendarDefault");
      await db
        .prepare("INSERT INTO engagement_calendar (year, data_json, updated_at) VALUES (?, ?, datetime('now'))")
        .run(def.DEFAULT_YEAR, def.defaultDataJson());
    }
  } catch (e) {
    console.error("[db] engagement_calendar seed:", e.message || e);
  }

  try {
    const { migrateLegacyUpcomingGrantKey } = require("../../config/adminGrants");
    await migrateLegacyUpcomingGrantKey(db);
  } catch (e) {
    console.error("[db] admin_grants upcoming migration:", e.message || e);
  }

  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS ticket_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL,
        sender_id INTEGER NOT NULL,
        body TEXT NOT NULL,
        sent_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(ticket_id) REFERENCES it_tickets(id) ON DELETE CASCADE,
        FOREIGN KEY(sender_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket_id ON ticket_messages (ticket_id);
      CREATE TABLE IF NOT EXISTS ticket_message_reads (
        ticket_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        last_read_message_id INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (ticket_id, user_id),
        FOREIGN KEY(ticket_id) REFERENCES it_tickets(id) ON DELETE CASCADE,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      );
    `);
  } catch (e) {
    console.error("[db] ticket_messages table:", e.message || e);
  }

  try {
    rawDb.exec(`ALTER TABLE ticket_messages ADD COLUMN edited_at TEXT DEFAULT NULL`);
  } catch (e) {
    if (!String(e.message || "").includes("duplicate column")) console.error("[db] ticket_messages edited_at:", e.message || e);
  }

  try {
    rawDb.exec(`
      CREATE INDEX IF NOT EXISTS idx_users_manager_id ON users (manager_id);
      CREATE INDEX IF NOT EXISTS idx_lessons_course_id ON lessons (course_id);
      CREATE INDEX IF NOT EXISTS idx_assignments_course_id ON assignments (course_id);
      CREATE INDEX IF NOT EXISTS idx_leave_requests_employee_id ON leave_requests (employee_id);
      CREATE INDEX IF NOT EXISTS idx_leave_requests_manager_id ON leave_requests (manager_id);
      CREATE INDEX IF NOT EXISTS idx_adp_time_off_balances_user_id ON adp_time_off_balances (user_id);
      CREATE INDEX IF NOT EXISTS idx_adp_time_off_requests_user_id ON adp_time_off_requests (user_id);
      CREATE INDEX IF NOT EXISTS idx_adp_time_off_requests_dates ON adp_time_off_requests (start_date, end_date);
      CREATE INDEX IF NOT EXISTS idx_it_tickets_user_id ON it_tickets (user_id);
      CREATE INDEX IF NOT EXISTS idx_it_tickets_assignee_id ON it_tickets (assignee_id);
      CREATE INDEX IF NOT EXISTS idx_company_content_items_section ON company_content_items (section);
      CREATE INDEX IF NOT EXISTS idx_manager_notifications_manager_id ON manager_notifications (manager_id);
      CREATE INDEX IF NOT EXISTS idx_manager_all_training_alerts_manager_id ON manager_all_training_alerts (manager_id);
      CREATE INDEX IF NOT EXISTS idx_manager_timeoff_notifications_manager_id ON manager_timeoff_notifications (manager_id);
      CREATE INDEX IF NOT EXISTS idx_resource_documents_business_unit_category ON resource_documents (business_unit, category);
    `);
  } catch (e) {
    console.error("[db] performance indexes:", e.message || e);
  }

  // Customer inquiry workflow (public-facing form → FSQA → Management)
  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS customer_inquiries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_name TEXT NOT NULL,
        customer_company TEXT,
        customer_email TEXT NOT NULL,
        customer_phone TEXT,
        inquiry_type TEXT NOT NULL DEFAULT 'general',
        product TEXT,
        subject TEXT NOT NULL,
        message TEXT NOT NULL,
        incident_date TEXT,
        status TEXT NOT NULL DEFAULT 'new',
        fsqa_comment TEXT,
        fsqa_reviewer TEXT,
        fsqa_reviewed_at TEXT,
        management_comment TEXT,
        management_reviewer TEXT,
        management_reviewed_at TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_customer_inquiries_status ON customer_inquiries (status);
      CREATE INDEX IF NOT EXISTS idx_customer_inquiries_created_at ON customer_inquiries (created_at);
    `);
  } catch (e) {
    console.error("[db] customer_inquiries table:", e.message || e);
  }

  try {
    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS hr_newsfeed (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        body TEXT,
        image_url TEXT,
        facilities TEXT,
        department TEXT,
        published INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);
  } catch (e) {
    console.error("[db] hr_newsfeed table:", e.message || e);
  }

  try {
    rawDb.exec("ALTER TABLE social_events ADD COLUMN video_url TEXT");
  } catch {}
  try {
    rawDb.exec("ALTER TABLE social_winners ADD COLUMN tier TEXT");
  } catch {}
  try {
    rawDb.exec("ALTER TABLE users ADD COLUMN adp_reports_to_oid TEXT");
  } catch {}

  // University topic/tab feature — custom tab names for resources
  try { rawDb.exec("ALTER TABLE courses ADD COLUMN topic TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE resource_documents ADD COLUMN topic TEXT"); } catch {}

  // Tab sort order table
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS resource_topic_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        facility TEXT NOT NULL,
        category TEXT NOT NULL,
        tab_order TEXT NOT NULL DEFAULT '[]',
        UNIQUE(facility, category)
      )`
    );
  } catch (e) { console.error("[sqlite] resource_topic_orders:", e.message); }

  // New-hire training assignment feature — split each statement for sql.js compatibility
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS department_training_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        department TEXT NOT NULL,
        resource_kind TEXT NOT NULL CHECK(resource_kind IN ('course','document')),
        course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
        document_id INTEGER REFERENCES resource_documents(id) ON DELETE CASCADE,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] department_training_templates: OK");
  } catch (e) { console.error("[sqlite] department_training_templates:", e.message); }
  try {
    rawDb.exec(`CREATE INDEX IF NOT EXISTS idx_dept_training_dept ON department_training_templates (department)`);
  } catch {}
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS user_training_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        resource_kind TEXT NOT NULL CHECK(resource_kind IN ('course','document')),
        course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
        document_id INTEGER REFERENCES resource_documents(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed')),
        assigned_at TEXT DEFAULT CURRENT_TIMESTAMP,
        completed_at TEXT,
        assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL
      )`
    );
    console.log("[sqlite] user_training_assignments: OK");
  } catch (e) { console.error("[sqlite] user_training_assignments:", e.message); }
  try {
    rawDb.exec(`CREATE INDEX IF NOT EXISTS idx_user_training_user ON user_training_assignments (user_id)`);
  } catch {}

  // Asset tracker — company equipment inventory
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS assets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        asset_tag TEXT UNIQUE,
        category TEXT NOT NULL DEFAULT 'Other',
        business_unit TEXT NOT NULL CHECK(business_unit IN ('AGC','AQM','SCF','ASP')),
        status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','assigned','maintenance','retired')),
        condition TEXT NOT NULL DEFAULT 'good' CHECK(condition IN ('new','good','fair','poor')),
        assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
        serial_number TEXT,
        location TEXT,
        purchase_date TEXT,
        purchase_cost REAL,
        notes TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] assets: OK");
  } catch (e) { console.error("[sqlite] assets table:", e.message); }
  try {
    rawDb.exec(`
      CREATE INDEX IF NOT EXISTS idx_assets_assigned_to ON assets (assigned_to);
      CREATE INDEX IF NOT EXISTS idx_assets_business_unit ON assets (business_unit);
    `);
  } catch {}

  // ─── New Product Development (NPD) workflow ────────────────────────────────
  // Restricted-access module: only visible to full admins, users with the
  // ADMIN_GRANT_KEYS.NPD grant, or users explicitly listed in
  // npd_access_users (same "exclusive access allowlist" pattern already used
  // for report_access_users).
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_number TEXT NOT NULL UNIQUE,
        customer_name TEXT NOT NULL,
        customer_number TEXT,
        product_name TEXT NOT NULL,
        product_description TEXT,
        sales_rep_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        plant TEXT,
        requested_launch_date TEXT,
        estimated_volume TEXT,
        packaging_requirement TEXT,
        request_type TEXT NOT NULL DEFAULT 'new_product' CHECK(request_type IN ('new_product','existing_product_modification')),
        customer_contact TEXT,
        general_comments TEXT,
        status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN (
          'draft','submitted','waiting_approval','in_progress','changes_requested',
          'rejected','customer_rejected','authorized_for_production','completed','cancelled','on_hold'
        )),
        current_step INTEGER NOT NULL DEFAULT 1,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        completed_at TEXT
      )`
    );
    console.log("[sqlite] npd_requests: OK");
  } catch (e) { console.error("[sqlite] npd_requests table:", e.message); }

  // npd_steps and npd_approvals — the 13-step pipeline's own tables — were
  // removed on 2026-11-07 along with the pipeline itself; see the DROP TABLE
  // loop further below (next to the Action Tracker removal) for the full
  // explanation and the complete list of 5 dropped tables.

  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES npd_requests(id) ON DELETE CASCADE,
        step_id INTEGER, -- historical; npd_steps table removed 2026-11-07, column kept for old rows
        file_name TEXT NOT NULL,
        original_file_name TEXT NOT NULL,
        file_url TEXT NOT NULL,
        file_type TEXT,
        uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] npd_attachments: OK");
  } catch (e) { console.error("[sqlite] npd_attachments table:", e.message); }

  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES npd_requests(id) ON DELETE CASCADE,
        step_id INTEGER, -- historical; npd_steps table removed 2026-11-07, column kept for old rows
        comment TEXT NOT NULL,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] npd_comments: OK");
  } catch (e) { console.error("[sqlite] npd_comments table:", e.message); }

  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_activity_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES npd_requests(id) ON DELETE CASCADE,
        step_id INTEGER, -- historical; npd_steps table removed 2026-11-07, column kept for old rows
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        user_name TEXT,
        action TEXT NOT NULL,
        old_status TEXT,
        new_status TEXT,
        description TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] npd_activity_log: OK");
  } catch (e) { console.error("[sqlite] npd_activity_log table:", e.message); }

  // Exclusive access allowlist — mirrors report_access_users. An admin with
  // the NPD grant adds specific people here; everyone else never sees the
  // module exists (main-nav item, dashboard, and every API route all check
  // this same list).
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_access_users (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] npd_access_users: OK");
  } catch (e) { console.error("[sqlite] npd_access_users table:", e.message); }

  // Separate, narrower allowlist for who can delete a request — full admins
  // can always delete; anyone else needs to be explicitly listed here.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_delete_access_users (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] npd_delete_access_users: OK");
  } catch (e) { console.error("[sqlite] npd_delete_access_users table:", e.message); }

  // Soft-delete columns on npd_requests — a deleted request drops off the
  // list but the row (and its full activity/approval/attachment history)
  // stays in the database.
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN deleted_at TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN deleted_by INTEGER"); } catch {}

  // Gate 1 launch scorecard — economics + qualitative scoring captured at
  // step 1 ("Create New Product Request") so Management Approval (step 2)
  // has an objective weighted score/priority to act on instead of a bare
  // yes/no. All additive/nullable: requests created before this column
  // migration just show as "not yet scored" until edited. volume_score,
  // revenue_score, gp_dollar_score, gp_percent_score, weighted_score and
  // priority_tier are never trusted from the client — npdScoring.js
  // recomputes them server-side on every create/update.
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN annual_volume_kg REAL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN annual_revenue REAL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN annual_gp_dollars REAL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN gp_percent REAL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN strategic_fit_score INTEGER"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN customer_market_value_score INTEGER"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN complexity_score INTEGER"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN speed_to_market_score INTEGER"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN volume_score INTEGER"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN revenue_score INTEGER"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN gp_dollar_score INTEGER"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN gp_percent_score INTEGER"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN weighted_score REAL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN priority_tier TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN capex_required REAL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN customer_commitment TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN key_strategic_rationale TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN key_risks_comments TEXT"); } catch {}
  // Channel and Start Date — two more Launch Scorecard workbook columns
  // (confirmed against the real sheet data on 2026-10-21), added alongside
  // Plant/Target Launch Date in the unified Gate 1 form. Additive/nullable,
  // same pattern as above.
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN channel TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN start_date TEXT"); } catch {}
  // "SLT Decision" — the workbook's own "Decision" column (free text in the
  // sheet, no dropdown there either; real values seen: SLT Approved, Hold,
  // Hold need more details). Additive/nullable, same pattern as above.
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN decision TEXT"); } catch {}

  // npd_approver_config, npd_notifications and npd_step_assignees were
  // removed on 2026-11-07 along with the 13-step pipeline they supported;
  // see the DROP TABLE loop further below (next to the Action Tracker
  // removal) for the full explanation.

  // SLT review (2026-11-07) — a requester submits a completed Gate 1
  // scorecard to one or more specific SLT members (picked from the
  // npd_slt_users roster below); any ONE of the people it was sent to
  // approving/rejecting/holding settles it (first response wins, not a
  // unanimous vote). review_status is the machine-checkable field Gate 2
  // will key off of; `decision` above stays as the free-text display
  // column but is now also set from the fixed Approved/Rejected/Hold
  // wording going forward. All additive/nullable.
  try {
    rawDb.exec(
      "ALTER TABLE npd_requests ADD COLUMN review_status TEXT CHECK(review_status IS NULL OR review_status IN ('pending_review','approved','rejected','hold'))"
    );
  } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN submitted_for_review_at TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN decision_by INTEGER REFERENCES users(id) ON DELETE SET NULL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN decision_at TEXT"); } catch {}

  // Roster of people who can be picked as an SLT approver when a request is
  // submitted for review. Admin-managed, same "allowlist" shape as
  // npd_access_users/npd_delete_access_users — being on this list doesn't
  // grant module access by itself, it just makes someone selectable.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_slt_users (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] npd_slt_users: OK");
  } catch (e) { console.error("[sqlite] npd_slt_users table:", e.message); }

  // Per-gate admin rosters (2026-11-27). See the matching migration (same
  // names, same rationale) in config/database/postgres.js.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate1_admins (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate2_admins (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate3_admins (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] npd_gate1_admins/npd_gate2_admins/npd_gate3_admins: OK");
  } catch (e) { console.error("[sqlite] per-gate admin tables:", e.message); }

  // Who a specific request was actually sent to for decision (a subset of
  // npd_slt_users, chosen per-request by whoever submitted it). decided_at
  // is set on whichever row belongs to the person who actually acted — the
  // other assigned rows for that request are left as-is (still "pending")
  // since the OR rule means they were simply never needed.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_request_approvers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES npd_requests(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        assigned_at TEXT DEFAULT CURRENT_TIMESTAMP,
        decided_at TEXT,
        UNIQUE(request_id, user_id)
      )`
    );
    console.log("[sqlite] npd_request_approvers: OK");
  } catch (e) { console.error("[sqlite] npd_request_approvers table:", e.message); }

  // Project Manager review (2026-12-14) — a new review round that sits
  // BEFORE the SLT round above, added by explicit request: "before sending
  // this request i want to send the Gate 1 details to the Project manager
  // so if any field is missing he or she can fill or update that and then
  // once they approve it then only it should send to SLT". Mirrors the SLT
  // round's shape exactly (its own admin-managed roster + its own
  // per-request approver/decision table), with one difference: on the SLT
  // round the requester picks the SLT approver(s) themselves; here, the
  // Project Manager who approves is the one who picks which SLT member(s)
  // it then goes to (see recordPmDecision/sendToSlt in
  // npdWorkflow.service.js). Same any-ONE-of-many semantics as SLT — first
  // PM response wins, not a unanimous vote. All additive/nullable, so this
  // is a fully optional stage: a request nobody ever sent to a Project
  // Manager behaves exactly as before and can still go straight to SLT.
  try {
    rawDb.exec(
      "ALTER TABLE npd_requests ADD COLUMN pm_review_status TEXT CHECK(pm_review_status IS NULL OR pm_review_status IN ('pending_review','approved','rejected','hold'))"
    );
  } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN pm_submitted_for_review_at TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN pm_submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN pm_decision_by INTEGER REFERENCES users(id) ON DELETE SET NULL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN pm_decision_at TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN pm_decision TEXT"); } catch {}

  // Roster of people who can be picked as a Project Manager when a request
  // is submitted for PM review. Same admin-managed "allowlist" shape as
  // npd_slt_users above — being on this list doesn't grant module access by
  // itself, it just makes someone selectable.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_pm_users (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] npd_pm_users: OK");
  } catch (e) { console.error("[sqlite] npd_pm_users table:", e.message); }

  // Who a specific request was actually sent to for Project Manager review
  // (a subset of npd_pm_users, chosen per-request by whoever submitted it).
  // Identical shape to npd_request_approvers above.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_request_pm_approvers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES npd_requests(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        assigned_at TEXT DEFAULT CURRENT_TIMESTAMP,
        decided_at TEXT,
        UNIQUE(request_id, user_id)
      )`
    );
    console.log("[sqlite] npd_request_pm_approvers: OK");
  } catch (e) { console.error("[sqlite] npd_request_pm_approvers table:", e.message); }

  // Gate 1 scoring rules (2026-11-15) — see the matching migration (same
  // name, same rationale) in config/database/postgres.js for the full
  // explanation of why this table is append-only and why NULL on
  // npd_requests.scoring_config_version_id needs no backfill.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_scoring_config_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        config_json TEXT NOT NULL,
        note TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] npd_scoring_config_versions: OK");
  } catch (e) { console.error("[sqlite] npd_scoring_config_versions table:", e.message); }
  try {
    rawDb.exec("ALTER TABLE npd_requests ADD COLUMN scoring_config_version_id INTEGER REFERENCES npd_scoring_config_versions(id)");
  } catch {}

  // Gate 2 — Launch readiness checklist (2026-11-15). See the matching
  // migration (same names, same rationale) in config/database/postgres.js,
  // and the big design comment at the top of
  // backend/src/services/npdGate2.service.js.
  try {
    rawDb.exec(
      "ALTER TABLE npd_requests ADD COLUMN gate2_status TEXT CHECK(gate2_status IS NULL OR gate2_status IN ('pending_review','approved','conditional_approval','rework','hold','rejected'))"
    );
  } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN gate2_submitted_for_review_at TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN gate2_submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN gate2_decision_by INTEGER REFERENCES users(id) ON DELETE SET NULL"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN gate2_decision_at TEXT"); } catch {}

  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate2_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES npd_requests(id) ON DELETE CASCADE,
        item_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'not_started' CHECK(status IN ('not_started','in_progress','ready','blocked','not_applicable')),
        owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        target_date TEXT,
        actual_date TEXT,
        notes TEXT,
        updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(request_id, item_key)
      )`
    );
    console.log("[sqlite] npd_gate2_items: OK");
  } catch (e) { console.error("[sqlite] npd_gate2_items table:", e.message); }

  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate2_approvers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES npd_requests(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        assigned_at TEXT DEFAULT CURRENT_TIMESTAMP,
        decided_at TEXT,
        UNIQUE(request_id, user_id)
      )`
    );
    console.log("[sqlite] npd_gate2_approvers: OK");
  } catch (e) { console.error("[sqlite] npd_gate2_approvers table:", e.message); }

  // Gate 2 — Action Tracker (2026-11-15, same day, REPLACES the 8-item
  // checklist above as Gate 2). See the matching migration (same names,
  // same rationale) in config/database/postgres.js, and the big design
  // comment at the top of backend/src/services/npdGate2.service.js.
  // npd_gate2_items above is left in place, untouched and no longer read by
  // anything — not dropped. npd_gate2_approvers above IS reused as-is.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate2_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES npd_requests(id) ON DELETE CASCADE,
        task_code TEXT NOT NULL,
        title TEXT NOT NULL,
        owner_name TEXT,
        department TEXT,
        status TEXT NOT NULL DEFAULT 'not_started' CHECK(status IN ('not_started','in_progress','on_hold','blocked','completed')),
        priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('low','medium','high','critical')),
        start_date TEXT,
        end_date TEXT,
        progress_percent INTEGER NOT NULL DEFAULT 0 CHECK(progress_percent >= 0 AND progress_percent <= 100),
        is_milestone INTEGER NOT NULL DEFAULT 0,
        notes TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        deleted_at TEXT,
        deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        UNIQUE(request_id, task_code)
      )`
    );
    console.log("[sqlite] npd_gate2_tasks: OK");
  } catch (e) { console.error("[sqlite] npd_gate2_tasks table:", e.message); }

  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate2_task_dependencies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL REFERENCES npd_gate2_tasks(id) ON DELETE CASCADE,
        depends_on_task_id INTEGER NOT NULL REFERENCES npd_gate2_tasks(id) ON DELETE CASCADE,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(task_id, depends_on_task_id),
        CHECK (task_id <> depends_on_task_id)
      )`
    );
    console.log("[sqlite] npd_gate2_task_dependencies: OK");
  } catch (e) { console.error("[sqlite] npd_gate2_task_dependencies table:", e.message); }

  // Gate 2 task "Assigned to" (2026-11-24). See the matching migration
  // (same name, same rationale) in config/database/postgres.js.
  try {
    rawDb.exec("ALTER TABLE npd_gate2_tasks ADD COLUMN assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL");
  } catch {}

  // Gate 2 cost analysis (T-003) approval (2026-12-30). See the matching
  // migration (same names, same rationale) in config/database/postgres.js.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate2_cost_approvers (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate2_notification_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER REFERENCES npd_requests(id) ON DELETE CASCADE,
        gate2_task_id INTEGER REFERENCES npd_gate2_tasks(id) ON DELETE CASCADE,
        recipient_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        recipient_name TEXT,
        recipient_email TEXT,
        kind TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'email',
        status TEXT NOT NULL,
        detail TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    // Executive Dashboard extra viewers (2026-12-30) — see postgres.js.
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_exec_dashboard_users (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] npd_gate2_cost_approvers/npd_gate2_notification_log/npd_exec_dashboard_users: OK");
  } catch (e) { console.error("[sqlite] npd_gate2_cost_approvers table:", e.message); }
  for (const col of [
    "approval_status TEXT",
    "approval_requested_at TEXT",
    "approval_requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL",
    "approval_decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL",
    "approval_decided_at TEXT",
    "approval_comment TEXT",
  ]) {
    try {
      rawDb.exec(`ALTER TABLE npd_gate2_tasks ADD COLUMN ${col}`);
    } catch {}
  }

  // Gate 2 per-task document uploads (2026-12-14) — "in the Gate 2 under
  // each task can you give an option to upload document in each task
  // whether it's an existing task or custom task and allow to upload in
  // all the formats like csv, excel, word, ppt, png etc". Reuses the
  // existing npd_attachments table (the same one Gate 1's request-level
  // attachments already use) via a nullable gate2_task_id foreign key: a
  // row with it set is a Gate 2 task attachment, NULL is an ordinary Gate 1
  // request-level attachment (unchanged — still handled entirely by
  // addAttachment in npdWorkflow.service.js). Same upload endpoint/storage
  // path either way. Works identically for a seeded template task and a
  // manually-added custom task since both are just plain rows in
  // npd_gate2_tasks with no structural difference between them. See the
  // matching migration (same name, same rationale) in
  // config/database/postgres.js.
  try {
    rawDb.exec("ALTER TABLE npd_attachments ADD COLUMN gate2_task_id INTEGER REFERENCES npd_gate2_tasks(id) ON DELETE CASCADE");
  } catch {}

  // One-time cleanup (2026-11-24). See the matching migration (same name,
  // same rationale, same portal_settings guard) in config/database/postgres.js.
  try {
    const migrated = rawDb
      .prepare("SELECT 1 FROM portal_settings WHERE setting_key = 'gate2_dependency_hardcode_cleanup' LIMIT 1")
      .get();
    if (!migrated) {
      rawDb.exec("DELETE FROM npd_gate2_task_dependencies");
      rawDb.exec(
        `INSERT INTO portal_settings (setting_key, setting_value, updated_at)
         VALUES ('gate2_dependency_hardcode_cleanup', '1', datetime('now'))`
      );
    }
  } catch {}

  // Gate 2 "Owner" admin-curated picklist (2026-11-27). See the matching
  // migration (same name, same rationale) in config/database/postgres.js.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate2_owner_options (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(name)
      )`
    );
    console.log("[sqlite] npd_gate2_owner_options: OK");
  } catch (e) { console.error("[sqlite] npd_gate2_owner_options table:", e.message); }

  // Gate 3 — Launch Execution Tracker (2026-11-24). See the matching
  // migration (same names, same rationale) in config/database/postgres.js,
  // and the big design comment at the top of
  // backend/src/services/npdGate3.service.js.
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN gate3_status TEXT CHECK(gate3_status IS NULL OR gate3_status IN ('in_progress','completed'))"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN gate3_started_at TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN gate3_completed_at TEXT"); } catch {}
  try { rawDb.exec("ALTER TABLE npd_requests ADD COLUMN gate3_completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL"); } catch {}

  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate3_task_library (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        step_number INTEGER NOT NULL,
        department TEXT NOT NULL,
        task_name TEXT NOT NULL,
        default_duration_days INTEGER,
        default_predecessor_step INTEGER,
        notes TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(step_number)
      )`
    );
    console.log("[sqlite] npd_gate3_task_library: OK");
  } catch (e) { console.error("[sqlite] npd_gate3_task_library table:", e.message); }

  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_gate3_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES npd_requests(id) ON DELETE CASCADE,
        step_number INTEGER NOT NULL,
        department TEXT,
        task_name TEXT NOT NULL,
        owner_name TEXT,
        predecessor_step INTEGER,
        planned_start TEXT,
        planned_end TEXT,
        actual_start TEXT,
        actual_end TEXT,
        status_override TEXT CHECK(status_override IS NULL OR status_override IN ('on_hold','complete')),
        notes TEXT,
        library_step_number INTEGER,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        deleted_at TEXT,
        deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        UNIQUE(request_id, step_number)
      )`
    );
    console.log("[sqlite] npd_gate3_tasks: OK");
  } catch (e) { console.error("[sqlite] npd_gate3_tasks table:", e.message); }

  // Gate 3 task "Assigned to" (2026-11-27). See the matching migration (same
  // name, same rationale) in config/database/postgres.js.
  try {
    rawDb.exec("ALTER TABLE npd_gate3_tasks ADD COLUMN assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL");
  } catch {}

  // Gate 2/Gate 3 task deadline reminders (2026-12-15) — "when project
  // manager will assign the task...add planned start and end date...if the
  // planned end date...get closer can we send a notification...or if it
  // gets delayed...remind them...email and in dashboard as well". One row
  // per (gate, task, reminder_type) tracks the last time that reminder was
  // sent, so npdDeadlineReminders.service.js's scan never double-sends a
  // "due_soon" reminder (sent at most once per task, ever) and never
  // re-sends an "overdue" reminder more often than every 3 days (gated by
  // comparing today's date against sent_at before re-sending). gate/task_id
  // together identify the task row (gate 2 -> npd_gate2_tasks.id, gate 3 ->
  // npd_gate3_tasks.id) — no FK, since the same column would need to point
  // at either table; the reminder scan simply stops creating/refreshing
  // rows for a task once it's deleted or completed, and an orphaned row
  // left behind by a deleted task is harmless (never read again). See the
  // matching migration (same name, same rationale) in
  // config/database/postgres.js.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS npd_task_deadline_reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gate INTEGER NOT NULL CHECK(gate IN (2, 3)),
        task_id INTEGER NOT NULL,
        reminder_type TEXT NOT NULL CHECK(reminder_type IN ('due_soon', 'overdue')),
        sent_at TEXT NOT NULL,
        delay_days INTEGER,
        UNIQUE(gate, task_id, reminder_type)
      )`
    );
    console.log("[sqlite] npd_task_deadline_reminders: OK");
  } catch (e) { console.error("[sqlite] npd_task_deadline_reminders table:", e.message); }

  // Master Calendar email subscription — one admin-configured row (always
  // id=1) controlling an automatic "send the whole calendar as an Excel
  // attachment" digest email. See sltCalendar.service.js. Mirrors the
  // Postgres table in config/database/postgres.js — keep both in sync.
  try {
    rawDb.exec(
      `CREATE TABLE IF NOT EXISTS slt_calendar_subscription (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        enabled INTEGER NOT NULL DEFAULT 0,
        frequency TEXT NOT NULL DEFAULT 'weekly' CHECK(frequency IN ('daily','weekly','monthly')),
        day_of_week INTEGER NOT NULL DEFAULT 1,
        day_of_month INTEGER NOT NULL DEFAULT 1,
        send_hour INTEGER NOT NULL DEFAULT 7,
        timezone TEXT NOT NULL DEFAULT 'America/New_York',
        recipient_mode TEXT NOT NULL DEFAULT 'calendar_access' CHECK(recipient_mode IN ('calendar_access','custom')),
        recipient_emails TEXT NOT NULL DEFAULT '[]',
        last_sent_period TEXT,
        last_sent_at TEXT,
        updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    console.log("[sqlite] slt_calendar_subscription: OK");
  } catch (e) { console.error("[sqlite] slt_calendar_subscription table:", e.message); }

  // Month, Prep Start Date, Prep Deadline, Materials Needed, Notes — never
  // exposed on the Add/Edit event form (see CALENDAR_FIELDS in
  // SltTrackerV2.jsx), only ever populated by the one-time source-workbook
  // import. Explicit request to remove them for good, not just hide them —
  // the full original data still exists in the source workbook file itself.
  // Requires SQLite 3.35+ (bundled with modern better-sqlite3); each is
  // independently try/caught so one failing never blocks the rest.
  for (const col of ["month_raw", "prep_start_date", "prep_deadline", "materials_needed", "notes"]) {
    try {
      rawDb.exec(`ALTER TABLE slt_calendar DROP COLUMN ${col}`);
    } catch (e) {
      if (!String(e.message || "").includes("no such column")) {
        console.error(`[sqlite] slt_calendar DROP COLUMN ${col}:`, e.message);
      }
    }
  }

  // Action Tracker Executive Board — removed entirely by explicit request
  // ("completely remove this... everything about this... all the tables
  // and whatever you have for this under administration delete everything
  // related to this"). These are its 11 tables: the legacy v1 trio
  // (already dead code, unused by any live route) plus the v2 Action
  // Register / Decision Queue / Decision Register / 90-Day Commitments /
  // import-tracking tables. Dropped child-table-first so a table that
  // references another (e.g. slt_action_status_history -> slt_actions) is
  // gone before the table it references. slt_calendar, slt_audit_log, and
  // slt_links are untouched — Master Calendar still uses them; only the
  // now-orphaned action/decision/commitment rows in the latter two are
  // purged, not the tables themselves.
  // slt_decision_register is deliberately NOT in this cleanup list any
  // more — see the matching comment in config/database/postgres.js. It was
  // one of the old Action Tracker Executive Board's tables, dropped here
  // along with the rest of that feature, but the name was later reused for
  // the new, currently-live Decisions feature. Since this loop re-runs on
  // every initDb() call, leaving it here wiped every decision on every
  // restart.
  for (const table of [
    "slt_action_items",
    "slt_calendar_events",
    "slt_decisions",
    "slt_action_status_history",
    "slt_actions",
    "slt_decision_queue",
    "slt_commitment_checkins",
    "slt_commitments",
    "slt_import_raw_rows",
    "slt_import_batches",
  ]) {
    try {
      rawDb.exec(`DROP TABLE IF EXISTS ${table}`);
    } catch (e) {
      console.error(`[sqlite] DROP TABLE ${table}:`, e.message);
    }
  }
  try {
    rawDb.exec(`DELETE FROM slt_audit_log WHERE entity_type <> 'calendar'`);
    rawDb.exec(`DELETE FROM slt_links WHERE from_type <> 'calendar' OR to_type <> 'calendar'`);
  } catch (e) {
    console.error("[sqlite] purging non-calendar slt_audit_log/slt_links rows:", e.message);
  }

  // New Product Development's 13-step approval-to-shipment pipeline — removed
  // entirely by explicit request on 2026-11-07, leaving New Product
  // Development as just Gate 1 (the Launch Scorecard). These 5 tables were
  // only ever used by that pipeline (steps, approvals, notifications,
  // per-step approver/assignee configuration) and are dropped here. Gate 1's
  // own data is untouched: npd_requests (the scorecard itself),
  // npd_attachments, npd_comments, npd_activity_log, npd_access_users, and
  // npd_delete_access_users all stay exactly as they are — only their
  // step_id columns (on attachments/comments/activity_log) stop pointing at
  // a real table, which SQLite never enforced structurally anyway.
  for (const table of ["npd_approvals", "npd_notifications", "npd_step_assignees", "npd_approver_config", "npd_steps"]) {
    try {
      rawDb.exec(`DROP TABLE IF EXISTS ${table}`);
    } catch (e) {
      console.error(`[sqlite] DROP TABLE ${table}:`, e.message);
    }
  }

  try {
    rawDb.exec(`
      CREATE INDEX IF NOT EXISTS idx_npd_requests_status ON npd_requests (status);
      CREATE INDEX IF NOT EXISTS idx_npd_requests_created_by ON npd_requests (created_by);
      CREATE INDEX IF NOT EXISTS idx_npd_requests_review_status ON npd_requests (review_status);
      CREATE INDEX IF NOT EXISTS idx_npd_attachments_request ON npd_attachments (request_id);
      CREATE INDEX IF NOT EXISTS idx_npd_attachments_gate2_task ON npd_attachments (gate2_task_id);
      CREATE INDEX IF NOT EXISTS idx_npd_comments_request ON npd_comments (request_id);
      CREATE INDEX IF NOT EXISTS idx_npd_activity_log_request ON npd_activity_log (request_id);
      CREATE INDEX IF NOT EXISTS idx_npd_request_approvers_request ON npd_request_approvers (request_id);
      CREATE INDEX IF NOT EXISTS idx_npd_request_approvers_user ON npd_request_approvers (user_id);
      CREATE INDEX IF NOT EXISTS idx_npd_scoring_config_versions_created_at ON npd_scoring_config_versions (created_at);
      CREATE INDEX IF NOT EXISTS idx_npd_gate2_items_request ON npd_gate2_items (request_id);
      CREATE INDEX IF NOT EXISTS idx_npd_gate2_approvers_request ON npd_gate2_approvers (request_id);
      CREATE INDEX IF NOT EXISTS idx_npd_gate2_approvers_user ON npd_gate2_approvers (user_id);
      CREATE INDEX IF NOT EXISTS idx_npd_requests_gate2_status ON npd_requests (gate2_status);
      CREATE INDEX IF NOT EXISTS idx_npd_gate2_tasks_request ON npd_gate2_tasks (request_id);
      CREATE INDEX IF NOT EXISTS idx_npd_gate2_task_deps_task ON npd_gate2_task_dependencies (task_id);
      CREATE INDEX IF NOT EXISTS idx_npd_gate2_task_deps_depends_on ON npd_gate2_task_dependencies (depends_on_task_id);
      CREATE INDEX IF NOT EXISTS idx_npd_gate3_tasks_request ON npd_gate3_tasks (request_id);
      CREATE INDEX IF NOT EXISTS idx_npd_requests_gate3_status ON npd_requests (gate3_status);
    `);
  } catch {}

  persist();
}

module.exports = { db, initDb, dbPath, isPostgres: false };
