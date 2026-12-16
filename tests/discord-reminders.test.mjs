import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const team = { id: "team", name: "Test", short_name: "TEST", discord_webhook_url: "https://example.invalid/webhook" };

function harness(options = {}) {
  const writes = [], requests = [], reads = [];
  let stateRead = 0;
  let now = options.now || "2026-09-07T01:00:00Z";
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return new Date(now).getTime(); }
  }
  const defaultState = { status: "not_submitted", submitted_at: null, salary_status: "not_submitted", projects: { status: "active" } };
  const supabase = { from(table) {
    const query = { table, mutation: null, values: null, filters: [] };
    for (const method of ["select", "eq", "in", "not", "order", "gte", "gt", "lt", "limit"]) {
      query[method] = (...args) => { query.filters.push([method, ...args]); return query; };
    }
    for (const method of ["update", "insert"]) {
      query[method] = (values) => { query.mutation = method; query.values = values; return query; };
    }
    async function execute(single) {
      if (query.mutation) {
        writes.push({ table, ...query.values });
        const result = options.onWrite?.(query, stateRead);
        if (result) return result;
        return { data: { id: "log" }, error: options.writeError || null };
      }
      reads.push(table);
      if (table === "discord_reminder_logs") {
        const data = options.logLookup ? options.logLookup(query.filters) : options.existingLog;
        return { data: data || null, error: null };
      }
      if (table === "project_teams" || table === "monthly_data_submissions") {
        if (options.readError) return { data: null, error: { message: "database unavailable" } };
        if (single) {
          const sequence = options.states || [defaultState];
          return { data: sequence[Math.min(stateRead++, sequence.length - 1)], error: null };
        }
        if (table === "project_teams") return { data: options.assignments || [], error: null };
      }
      return { data: options.tables?.[table] ?? (single ? null : []), error: null };
    }
    query.single = query.maybeSingle = () => execute(true);
    query.then = (resolve, reject) => execute(false).then(resolve, reject);
    return query;
  } };
  const mocks = {
    "@/lib/admin-auth": { getAdminSession: async () => options.adminSession || null },
    "@/lib/supabase-server": { createSupabaseServerClient: () => supabase },
    "@/lib/settlement-report-template": { SETTLEMENT_REPORT_TEMPLATE_BASE64: "" },
    "@/lib/xlsx-template": {
      fillXlsxTemplate: () => Buffer.from("test workbook"),
      extendWorksheetToMaxColumn: (value) => value,
      trimWorksheetToMaxColumn: (value) => value,
    },
    ...options.mocks,
  };
  const cache = new Map();
  function load(relative) {
    const filename = path.resolve(root, relative);
    if (cache.has(filename)) return cache.get(filename);
    const exports = {};
    cache.set(filename, exports);
    const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, {
      exports, Buffer, Uint8Array, URL, Response, Request, Intl, Date: Clock,
      console: { error() {} },
      process: { env: { NEXT_PUBLIC_SUPABASE_URL: "test", NEXT_PUBLIC_SUPABASE_ANON_KEY: "test", SUPABASE_SERVICE_ROLE_KEY: "test", CRON_SECRET: "cron-test", ...options.env } },
      fetch: async (url, init) => { requests.push({ url, ...init }); return { ok: true }; },
      require(name) {
        if (name in mocks) return mocks[name];
        const target = name.startsWith("@/") ? path.join(root, "src", name.slice(2)) : path.resolve(path.dirname(filename), name);
        return load(target + ".ts");
      },
    }, { filename });
    return exports;
  }
  const sender = load("src/lib/discord-reminders.ts");
  const send = (extra = {}) => sender.sendDiscordReminderOnce({
    supabase, team, reminderType: "project_submission", itemId: "project", targetMonth: null,
    reminderKey: "before-1", content: "test message", dryRun: false, ...extra,
  });
  return { load, sender, send, supabase, writes, reads, requests, setNow: (value) => { now = value; } };
}

function cronRequest(params = "", authorization = "Bearer cron-test") {
  return new Request(`https://example.invalid/api/cron/discord-reminders${params}`, { headers: { authorization } });
}

test("only explicit unsubmitted/draft/returned statuses are eligible", () => {
  const h = harness();
  const policy = h.load("src/lib/submission-reminder-policy.ts");
  for (const status of ["not_submitted", "draft", "returned"]) assert.equal(policy.isSubmissionReminderTarget(status), true);
  for (const status of ["submitted", "reviewing", "resubmitted", "pending", "pending_review", "approved", "exported", "new_unknown_status", "", null]) {
    assert.equal(policy.isSubmissionReminderTarget(status), false, String(status));
  }
  assert.equal(policy.isProjectReminderTarget({ status: "draft", submitted_at: "2026-09-01" }), false);
  assert.equal(policy.isProjectReminderTarget({ status: "returned", submitted_at: "2026-09-01" }), true);
});

test("QTD/RC legacy exports and approved records never send, including manual reminders", async () => {
  for (const status of ["exported", "approved", "submitted", "reviewing"]) {
    for (const reminderKey of ["before-1", "manual-test"]) {
      const h = harness({ states: [{ status, projects: { status: "active" } }] });
      assert.equal(await h.send({ reminderKey }), "skipped");
      assert.equal(h.requests.length, 0);
      assert.equal(h.writes[0].delivery_status, "skipped");
    }
  }
});

test("salary and monthly approvals remain independent regardless of screenshots", async () => {
  for (const [status, salary_status, monthlyResult, salaryResult] of [
    ["approved", "not_submitted", "skipped", "wouldSend"],
    ["not_submitted", "approved", "wouldSend", "skipped"],
    ["submitted", "draft", "skipped", "wouldSend"],
    ["draft", "submitted", "wouldSend", "skipped"],
    ["approved", "approved", "skipped", "skipped"],
  ]) {
    const h = harness({ states: [{ status, salary_status, player_rows: [] }] });
    assert.equal(await h.send({ reminderType: "monthly_data", targetMonth: "2026-08", dryRun: true }), monthlyResult);
    assert.equal(await h.send({ reminderType: "monthly_salary_screenshot", targetMonth: "2026-08", dryRun: true }), salaryResult);
    assert.equal(h.writes.length, 0);
  }
});

test("approval between candidate selection and dispatch cancels delivery", async () => {
  const h = harness({ states: [
    { status: "draft", projects: { status: "active" } },
    { status: "approved", projects: { status: "active" } },
  ] });
  assert.equal(await h.send(), "skipped");
  assert.equal(h.requests.length, 0);
  assert.equal(h.writes.at(-1).status_before_send, "approved");
  assert.equal(h.writes.at(-1).skip_reason, "already_submitted");
});

test("monthly withdrawal resumes reminders independently of salary; resubmission stops queued reminders", async () => {
  for (const reminderKey of ["before-1", "manual-test"]) {
    const withdrawn = { status: "draft", submitted_at: null, salary_status: "approved" };
    const h = harness({ states: [withdrawn] });
    assert.equal(await h.send({ reminderType: "monthly_data", targetMonth: "2026-10", reminderKey, content: (status) => `status:${status}` }), "sent");
    assert.equal(JSON.parse(h.requests[0].body).content, "status:draft");
    assert.equal(await h.send({ reminderType: "monthly_salary_screenshot", targetMonth: "2026-10", reminderKey }), "skipped");
    assert.equal(h.requests.length, 1);
    for (const status of ["submitted", "reviewing", "approved"]) {
      const race = harness({ states: [withdrawn, { ...withdrawn, status }] });
      assert.equal(await race.send({ reminderType: "monthly_data", targetMonth: "2026-10", reminderKey }), "skipped");
      assert.equal(race.requests.length, 0);
    }
  }
});

test("read errors, unknown states and missing project assignments cannot send", async () => {
  for (const [options, expected] of [
    [{ readError: true }, "failed"],
    [{ states: [{ status: "unexpected", projects: { status: "active" } }] }, "failed"],
    [{ states: [null] }, "skipped"],
    [{ states: [{ status: "draft", projects: { status: "archived" } }] }, "skipped"],
  ]) {
    const h = harness(options);
    assert.equal(await h.send(), expected);
    assert.equal(h.requests.length, 0);
    assert.ok(h.writes[0].skip_reason);
  }
  const h = harness({ states: [null] });
  assert.equal(await h.send({ reminderType: "monthly_data", targetMonth: "2026-08", dryRun: true }), "wouldSend");
});

test("latest eligible status controls reminder text and audit, with existing dedup preserved", async () => {
  const h = harness({ states: [
    { status: "not_submitted", projects: { status: "active" } },
    { status: "returned", projects: { status: "active" } },
  ] });
  assert.equal(await h.send({ reminderKey: "manual-test", content: (status) => `status:${status}` }), "sent");
  assert.equal(JSON.parse(h.requests[0].body).content, "status:returned");
  assert.equal(h.writes[0].source, "manual");
  assert.equal(h.writes.at(-1).status_before_send, "returned");
  assert.ok(h.writes.at(-1).checked_at);
  const duplicate = harness({ existingLog: { id: "old", delivery_status: "sent" } });
  assert.equal(await duplicate.send(), "skipped");
  assert.equal(duplicate.requests.length, 0);
});

test("a stale return notification is suppressed after resubmission/approval", async () => {
  for (const status of ["draft", "submitted", "approved"]) {
    const h = harness({ states: [{ status, projects: { status: "active" } }] });
    assert.equal(await h.send({ reminderType: "project_submission_returned" }), "skipped");
    assert.equal(h.requests.length, 0);
  }
});

test("automatic reminders only run on weekdays from 10:00 to 10:59 in Tokyo", async () => {
  for (const [now, reason] of [
    ["2026-09-05T10:10:00+09:00", "weekend"],
    ["2026-09-06T10:10:00+09:00", "weekend"],
    ["2026-09-07T00:00:00+09:00", "outside_sending_hours"],
    ["2026-12-15T01:54:12+09:00", "outside_sending_hours"],
    ["2026-12-15T09:59:59+09:00", "outside_sending_hours"],
    ["2026-12-15T11:00:00+09:00", "outside_sending_hours"],
    ["2026-12-15T21:38:13+09:00", "outside_sending_hours"],
  ]) {
    const h = harness({ now });
    const route = h.load("src/app/api/cron/discord-reminders/route.ts");
    const result = await route.GET(cronRequest());
    assert.equal((await result.json()).skipReason, reason);
    assert.equal(await h.send(), "skipped");
    assert.equal(h.reads.length, 0);
    assert.equal(await h.send({ reminderKey: "manual-test" }), "sent");
    assert.equal(h.requests.length, 1);
  }
  for (const now of ["2026-09-07T10:00:00+09:00", "2026-12-15T10:59:59+09:00"]) {
    const h = harness({ now });
    assert.equal(await h.send(), "sent");
  }
});

test("no page-load nudge, no old POST endpoint and only authenticated cron GETs", async () => {
  const page = fs.readFileSync(path.join(root, "src/app/admin/reviews/page.tsx"), "utf8");
  assert.doesNotMatch(page, /AutoDiscordReminderNudge|api\/cron\/discord-reminders/);
  const h = harness({ adminSession: { role: "admin" } });
  const route = h.load("src/app/api/cron/discord-reminders/route.ts");
  assert.equal(route.POST, undefined);
  assert.equal((await route.GET(cronRequest("?source=admin_reviews"))).status, 401);
  assert.equal((await route.GET(cronRequest("?secret=cron-test", ""))).status, 401);
  assert.equal((await route.GET(cronRequest("", "Bearer wrong"))).status, 401);
  const unconfigured = harness({ env: { CRON_SECRET: "" } });
  assert.equal((await unconfigured.load("src/app/api/cron/discord-reminders/route.ts").GET(cronRequest())).status, 401);
  assert.equal(h.reads.length, 0);
  assert.equal(h.requests.length, 0);
});

test("24h after a return is an elapsed-time cutoff specific to each submission, not midnight", async () => {
  const now = "2026-12-17T10:10:00+09:00";
  for (const [reminderType, field] of [
    ["monthly_data", "returned_at"],
    ["monthly_salary_screenshot", "salary_returned_at"],
    ["project_submission", "returned_at"],
  ]) {
    const item = { reminderType, itemId: "2026-11", targetMonth: "2026-11" };
    const state = { status: "returned", salary_status: "returned", projects: { status: "active" } };
    const recent = { ...state, [field]: "2026-12-16T15:40:29+09:00" };
    const h = harness({ now, states: [recent] });
    assert.equal(await h.send(item), "skipped");
    assert.equal(h.writes[0].skip_reason, "return_cooldown");
    assert.equal(h.requests.length, 0);
    assert.equal(await h.send({ ...item, reminderKey: "manual-test" }), "sent");
    assert.equal(await h.send({ ...item, reminderType: reminderType + "_returned" }), "sent");
    assert.equal(h.requests.length, 2);

    for (const [at, expected] of [["10:10:01", "skipped"], ["10:10:00", "sent"]]) {
      const edge = harness({ now, states: [{ ...state, [field]: `2026-12-16T${at}+09:00` }] });
      assert.equal(await edge.send(item), expected);
    }
    const race = harness({ now, states: [{ ...state, status: "draft", salary_status: "draft" }, recent] });
    assert.equal(await race.send(item), "skipped");
    assert.equal(race.writes.at(-1).skip_reason, "return_cooldown");
    assert.equal(race.requests.length, 0);
  }
  const h = harness({ now, states: [{ status: "returned", returned_at: "2026-12-16T15:40:29+09:00", salary_status: "draft" }] });
  assert.equal(await h.send({ reminderType: "monthly_salary_screenshot", targetMonth: "2026-11" }), "sent");
});

test("withdrawn drafts with a cleared return timestamp still respect a recent notice", async () => {
  const h = harness({ states: [{ status: "draft" }], logLookup: filters => {
    const has = (op, col, value) => filters.some(([f, k, v]) => f === op && k === col && v === value);
    if (has("eq", "reminder_type", "monthly_data_returned") && has("eq", "team_id", team.id) &&
        has("eq", "item_id", "2026-08") && has("eq", "delivery_status", "sent") &&
        has("gt", "sent_at", "2026-09-06T01:00:00.000Z")) return { id: "recent" };
    return null;
  } });
  assert.equal(await h.send({ reminderType: "monthly_data", targetMonth: "2026-08", itemId: "2026-08" }), "skipped");
  assert.equal(h.writes[0].skip_reason, "return_cooldown");
  assert.equal(h.requests.length, 0);
});

test("return notices are immediate, once per submitted version, independent of the clock and type", async () => {
  const row = {
    id: "submission", target_month: "2026-08", teams: team,
    status: "returned", salary_status: "returned", projects: { id: "project", status: "active" },
    submitted_at: "2026-09-06T20:01:00+09:00", salary_submitted_at: "2026-09-06T20:02:00+09:00",
    returned_at: "2026-09-06T20:03:00+09:00", salary_returned_at: "2026-09-06T20:03:00+09:00",
  };
  const sent = new Set();
  const h = harness({
    now: "2026-09-06T20:03:00+09:00", mocks: { "server-only": {} }, states: [row],
    logLookup: filters => {
      const key = filters.find(([, field]) => field === "reminder_key")?.[2];
      const kind = filters.find(([, field]) => field === "reminder_type")?.[2];
      return sent.has(kind + key) ? { id: "existing", delivery_status: "sent" } : null;
    },
    onWrite: ({ values }) => {
      if (values.reminder_key) sent.add(values.reminder_type + values.reminder_key);
    },
  });
  const { sendMonthlyReturnReminder, sendProjectReturnReminder } = h.load("src/lib/return-reminders.ts");
  const monthly = reviewKind => sendMonthlyReturnReminder({ supabase: h.supabase, submissionId: row.id, reviewKind });
  const project = () => sendProjectReturnReminder({ supabase: h.supabase, projectTeamId: row.id });
  assert.equal(await monthly("monthly"), "sent");
  assert.equal(await monthly("salary"), "sent");
  assert.equal(await project(), "sent");
  row.submitted_at = "2026-09-06T20:03:30+09:00";
  h.setNow("2026-09-06T20:04:00+09:00");
  assert.equal(await monthly("monthly"), "sent");
  assert.equal(await monthly("salary"), "skipped");
  assert.equal(await project(), "sent");
  h.setNow("2026-09-06T21:01:00+09:00");
  assert.equal(await monthly("monthly"), "skipped");
  assert.equal(await project(), "skipped");
  assert.equal(h.requests.length, 5);
});

test("late dispatch, same-day retries and competing claims do not double-send", async () => {
  const late = harness({ onWrite: () => { late.setNow("2026-09-07T11:00:00+09:00"); } });
  assert.equal(await late.send(), "skipped");
  assert.equal(late.writes.at(-1).skip_reason, "outside_sending_hours");
  assert.equal(late.requests.length, 0);
  const alreadySent = harness({ logLookup: filters => filters.some(([op]) => op === "gte") ? { id: "earlier" } : null });
  assert.equal(await alreadySent.send(), "skipped");
  assert.equal(alreadySent.requests.length, 0);
  const existing = { id: "old", delivery_status: "skipped", sent_at: "2026-09-07T00:59:59Z" };
  const lostClaim = harness({
    logLookup: filters => filters.some(([, column]) => column === "reminder_key") ? existing : null,
    onWrite: query => {
      for (const col of ["id", "delivery_status", "sent_at"]) {
        assert.ok(query.filters.some(([op, k, v]) => op === "eq" && k === col && v === existing[col]));
      }
      return { data: null, error: null };
    },
  });
  assert.equal(await lostClaim.send(), "skipped");
  assert.equal(lostClaim.writes.length, 1);
  assert.equal(lostClaim.requests.length, 0);
  const collision = harness({ writeError: { code: "23505" } });
  assert.equal(await collision.send(), "skipped");
  assert.equal(collision.requests.length, 0);
});

test("scheduled cadence is still 7, 3, 1, due day and every overdue weekday", async () => {
  const projects = Array.from({ length: 11 }, (_, day) => ({
    id: String(day), title: "Test", status: "active", deadline_at: `2026-09-${String(5 + day).padStart(2, "0")}T23:59:00+09:00`,
  }));
  const h = harness({
    tables: { teams: [team], projects },
    assignments: projects.map(p => ({ project_id: p.id, team_id: team.id })),
    mocks: { "@/lib/monthly-data": { buildMonthlyReminderSettings: () => [], isMonthlyReminderEligibleMonth: () => true } },
  });
  const result = await h.load("src/app/api/cron/discord-reminders/route.ts").GET(cronRequest());
  assert.equal((await result.json()).sent, 6);
  const claims = h.writes.filter(r => r.delivery_status === "sending");
  assert.deepEqual(claims.map(r => r.item_id), ["0", "1", "2", "3", "5", "9"]);
  assert.ok(claims.every(r => r.source === "scheduled" && r.reminder_key === "scheduled-2026-09-07"));
});

test("project assignment query failure stops the entire automatic batch", async () => {
  const h = harness({ readError: true, tables: {
    teams: [team], projects: [{ id: "project", title: "Test", status: "active", deadline_at: "2026-09-08T23:59:00+09:00" }],
  } });
  const response = await h.load("src/app/api/cron/discord-reminders/route.ts").GET(cronRequest());
  assert.equal(response.status, 500);
  assert.match((await response.json()).error, /database unavailable/);
  assert.equal(h.requests.length, 0);
});

test("Excel export records its timestamp without writing an approval status", async () => {
  const h = harness({ states: [{ id: "project-team", status: "approved", projects: { title: "Test" }, teams: team }] });
  const route = h.load("src/app/api/admin/project-teams/[projectTeamId]/export/route.ts");
  const response = await route.GET(new Request("https://example.invalid/export"), { params: Promise.resolve({ projectTeamId: "project-team" }) });
  assert.equal(response.status, 200);
  const update = h.writes.find((row) => row.table === "project_teams");
  assert.ok(update.exported_at);
  assert.equal(Object.hasOwn(update, "status"), false);
});
