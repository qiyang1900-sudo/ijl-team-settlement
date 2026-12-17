import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as crypto from "node:crypto";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

function compile(file, imports = {}, extra = "") {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8") + extra, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { exports, Error, URL, Date, Intl, File, FormData, process: { env: {} }, require: name => imports[name] || {} });
  return exports;
}
const monthly = compile("src/lib/monthly-data.ts");
const page = compile("src/app/team/reward/page.tsx", { "@/lib/monthly-data": monthly },
  "\nexport { findMatchingPlayerRow, validateMonthlyPlayerIdentities, mergeMonthlyRowsPreservingSalary, mergeSalaryRowsPreservingMonthlyDraft };\n");
const importer = compile("src/lib/monthly-import.ts", { "./monthly-data": monthly });
const labels = compile("src/lib/project-labels.ts");
const project = compile("src/lib/project-submission-save.ts", {
  "./project-labels": labels,
  "node:crypto": crypto,
  "./tax-rate": compile("src/lib/tax-rate.ts"),
  "./invoice-upload-links": compile("src/lib/invoice-upload-links.ts"),
  "./report-screenshots": compile("src/lib/report-screenshots.ts"),
});
const row = (id, changes = {}) => ({ ...monthly.emptyMonthlyPlayerRow(), playerId: id, playerHandle: id, playerName: id, ...changes });
const plain = value => JSON.parse(JSON.stringify(value));

test("new roster members never inherit another member's salary or SNS data by position", () => {
  const saved = [row("p1", { salaryAmount: "118182", xTweetCount: "31" }), row("p2", { xTweetCount: "7" })];
  const incoming = [row("p3", { salaryAmount: "123" }), row("p1"), row("p2")];
  page.validateMonthlyPlayerIdentities(incoming, saved);
  const salary = page.mergeSalaryRowsPreservingMonthlyDraft({ salaryRows: incoming, existingPlayerRows: saved });
  assert.equal(salary[0].playerId, "p3");
  assert.equal(salary[0].xTweetCount, "");
  assert.equal(salary[1].xTweetCount, "31");
  const data = page.mergeMonthlyRowsPreservingSalary({ monthlyRows: incoming, existingPlayerRows: saved });
  assert.equal(data[0].salaryAmount, "");
  assert.equal(data[1].salaryAmount, "118182");
  assert.equal(page.findMatchingPlayerRow(row("p4", { playerName: "p1" }), saved), null);
});

test("truncated or duplicate roster saves fail instead of dropping stored members", () => {
  const saved = [row("p1"), row("p2")];
  assert.throws(() => page.validateMonthlyPlayerIdentities([row("p1")], saved), /含まれていません/);
  assert.throws(() => page.validateMonthlyPlayerIdentities([row("p1"), row("p1"), row("p2")], saved), /重複/);
  assert.throws(() => page.findMatchingPlayerRow(row("p1"), [row("p1"), row("p1")]), /重複/);
  assert.doesNotThrow(() => page.validateMonthlyPlayerIdentities([row("p2"), row("p1")], saved));
});

test("overwrite import preserves empty source cells and unrelated salary/YT values; explicit zero replaces", () => {
  const saved = [row("p1", { xTweetCount: "31", xEngagements: "100", salaryAmount: "118182", youtubeVideoViews: "999" })];
  const before = plain(saved);
  const result = importer.mergeImportedMonthlyRows({ existingRows: saved, incomingRows: [row("p1", { xTweetCount: "", xEngagements: "0" })], dataType: "x", mode: "overwrite" });
  assert.equal(result[0].xTweetCount, "31");
  assert.equal(result[0].xEngagements, "0");
  assert.equal(result[0].salaryAmount, "118182");
  assert.equal(result[0].youtubeVideoViews, "999");
  assert.deepEqual(plain(saved), before);
  const fill = importer.mergeImportedMonthlyRows({ existingRows: saved, incomingRows: [row("p1", { xEngagements: "88" })], dataType: "x", mode: "fill" });
  assert.equal(fill[0].xEngagements, "100");
  assert.throws(() => importer.mergeImportedMonthlyRows({ existingRows: saved, incomingRows: [row("p1"), row("p1")], dataType: "x", mode: "overwrite" }), /账号重复/);
});

function fixture(overrides = {}, template = "subsidy_report") {
  const state = { project: { id: "project", project_id: "parent", team_id: "team", status: "draft", ...overrides }, company: null, summary: [], details: [], reports: [], files: [] };
  const formData = new FormData();
  for (const [key, value] of Object.entries({ base_revision: project.projectSubmissionRevision(state), action_type: "draft", summary_count: "1", detail_count: "1", tax_rate: "0.1", report_total_amount: "110", quantity_0: "1", unit_price_0: "100" })) formData.set(key, value);
  const calls = [];
  const supabase = { rpc: async (name, args) => {
    calls.push({ name, args });
    if (name === "project_submission_state") return { data: state };
    return { error: { message: "simulated transaction failure" } };
  }, from: table => {
    if (table === "projects") return { select: () => ({ eq: (key, id) => {
      assert.equal(key, "id");
      assert.equal(id, state.project.project_id);
      return { single: () => ({ data: { template_type: template } }) };
    } }) };
    throw Error("Unexpected non-atomic table write");
  } };
  const storageClient = { storage: { from: () => ({ upload: async () => { calls.push({ name: "upload" }); return {}; }, getPublicUrl: () => ({ data: { publicUrl: "https://example.test/new" } }) }) } };
  return { state, calls, formData, supabase, storageClient, teamId: "team", projectTeamId: "project" };
}

test("project stale revisions and locked submissions fail before any upload or write", async () => {
  for (const status of ["submitted", "resubmitted", "reviewing", "approved", "exported"]) {
    const f = fixture({ status });
    await assert.rejects(project.saveProjectSubmission(f), /変更できません/);
    assert.equal(f.calls.length, 1);
  }
  const f = fixture();
  f.formData.set("base_revision", "stale");
  await assert.rejects(project.saveProjectSubmission(f), /旧バージョン/);
  assert.equal(f.calls.length, 1);
});

test("project validates every image before uploading the first and preserves the snapshot on failure", async () => {
  const f = fixture();
  f.formData.append("report_screenshot_0", new File(["image"], "valid.png", { type: "image/png" }));
  f.formData.append("report_screenshot_0", new File(["document"], "invalid.txt", { type: "text/plain" }));
  await assert.rejects(project.saveProjectSubmission(f), /画像のみ/);
  assert.equal(f.calls.length, 1);
});

test("project saves send one atomic request and propagate specific errors without partial table deletes", async () => {
  const f = fixture();
  const before = plain(f.state);
  await assert.rejects(project.saveProjectSubmission(f), /simulated transaction failure/);
  assert.deepEqual(f.calls.map(c => c.name), ["project_submission_state", "save_project_submission_atomic"]);
  assert.deepEqual(plain(f.state), before);
  assert.deepEqual(plain(f.calls[1].args.p_before), before);
  assert.equal(f.calls[1].args.p_payload.details[0].unit_price, 100);
});

function invoiceFixture(status, { team = "AWG", concurrentChange = false } = {}) {
  const f = fixture({ status, updated_at: "updated", returned_at: status === "returned" ? "returned" : null }, "content_incentive");
  f.formData = new FormData();
  f.formData.set("action_type", "submit");
  f.formData.set("invoice_uploaded", "on");
  f.formData.set("base_revision", project.projectSubmissionRevision(f.state));
  const read = f.supabase.from;
  f.supabase.from = (table) => {
    if (table === "projects") return read(table);
    if (table === "teams") return { select: () => ({ eq: () => ({ single: () => ({ data: { short_name: team } }) }) }) };
    assert.equal(table, "project_teams");
    const where = {};
    return { update: (values) => ({
      eq(key, value) { where[key] = value; return this; },
      is(key, value) { where[key] = value; return this; },
      select() { return this; },
      maybeSingle() {
        assert.deepEqual(where, f.state.project);
        if (concurrentChange) return { data: null };
        f.calls.push({ name: "confirmation", values });
        return { data: { id: f.projectTeamId, status: values.status } };
      },
    }) };
  };
  return f;
}

test("incentives submit and resubmit with one guarded confirmation and no report rows or profile writes", async () => {
  for (const status of ["not_submitted", "returned"]) {
    const f = invoiceFixture(status);
    const saved = await project.saveProjectSubmission(f);
    assert.equal(saved.status, "success");
    assert.deepEqual(f.calls.map(c => c.name), ["project_submission_state", "confirmation"]);
    const { values } = f.calls[1];
    assert.equal(values.status, status === "returned" ? "resubmitted" : "submitted");
    assert.equal(values.return_reason, null);
    assert.equal(labels.hasConfirmedInvoice(values.status, values.submitted_at), true);
    assert.equal(labels.hasConfirmedInvoice("returned", values.submitted_at), false);
    assert.equal(labels.hasConfirmedInvoice("approved", null), false);
  }
});

test("invoice confirmation requires checkbox, assigned folder, current state and editable submission", async () => {
  const unchecked = invoiceFixture("not_submitted");
  unchecked.formData.delete("invoice_uploaded");
  await assert.rejects(project.saveProjectSubmission(unchecked), /チェック/);
  const draft = invoiceFixture("returned");
  draft.formData.set("action_type", "draft");
  await assert.rejects(project.saveProjectSubmission(draft), /チェック/);
  await assert.rejects(project.saveProjectSubmission(invoiceFixture("submitted")), /変更できません/);
  await assert.rejects(project.saveProjectSubmission(invoiceFixture("returned", { concurrentChange: true })), /更新/);
  await assert.rejects(project.saveProjectSubmission(invoiceFixture("not_submitted", { team: "UNKNOWN" })), /フォルダ/);
  const fake = fixture({}, "invoice_report");
  fake.formData.set("template_type", "content_incentive");
  fake.formData.delete("summary_count");
  await assert.rejects(project.saveProjectSubmission(fake), /項目数/);
});

test("only the content incentive template removes the report and draft controls", () => {
  const imports = {
    react: React, "react/jsx-runtime": jsx, "react-dom": { useFormStatus: () => ({ pending: false }) },
    "next/navigation": { useRouter: () => ({}) },
    "@/lib/tax-rate": compile("src/lib/tax-rate.ts"),
    "@/lib/report-screenshots": compile("src/lib/report-screenshots.ts"),
  };
  const dir = "src/app/team/projects/[projectTeamId]/";
  const Form = compile(dir + "SubmissionForm.tsx", {
    ...imports, "./SubmitButtons": compile(dir + "SubmitButtons.tsx", imports),
  }).default;
  function render(type, currentStatus = "not_submitted") {
    return renderToStaticMarkup(React.createElement(Form, {
      invoiceOnly: labels.isInvoiceOnlyProject(type), currentStatus, invoiceUploadUrl: "https://example.test",
      invoiceConfirmed: false, detailRows: [], summaryRows: [], reportRows: [], screenshotFiles: [],
    }));
  }
  const html = render("content_incentive");
  assert.match(html, /請求書をアップロードしました/);
  assert.match(html, /審査へ提出/);
  assert.doesNotMatch(html, /下書き保存|契約・口座情報|検収総表|精算明細|結果報告|summary_count|detail_count/);
  assert.doesNotMatch(render("content_incentive", "approved"), /審査へ提出/);
  for (const type of ["subsidy_report", "transportation_report", "invoice_report", "prize_report", "other"]) {
    assert.match(render(type), /契約・口座情報.*検収総表.*精算明細.*結果報告.*請求書.*下書き保存/s);
  }
});
