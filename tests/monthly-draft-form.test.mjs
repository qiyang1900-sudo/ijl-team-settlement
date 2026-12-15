import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "..");
function compile(file, imports = {}, globals = {}, extra = "") {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8") + extra, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { exports, Date, File, FormData, URL, require: (name) => imports[name] || {}, ...globals });
  return exports;
}
const activities = compile("src/lib/club-activities.ts");
const monthly = compile("src/lib/monthly-data.ts");
const content = compile("src/lib/monthly-content.ts");
const official = { ...monthly.createOfficialMonthlyRow("SZ"), youtubeVideoViews: "1000000" };
const player = { ...monthly.emptyMonthlyPlayerRow(0), playerName: "Player", playerId: "p1" };
const activity = { ...activities.emptyClubActivityItem(), link: "https://example.test/new-event", imageUrl: "https://example.test/saved.png", imageName: "saved.png" };
const nodes = (node) => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];

class TestButton { constructor(value) { this.value = value; } }

function harness({ draft, readFails = false, archiveFails = false, actionResult, pending = false, ...overrides } = {}) {
  let index = 0;
  let dirty = false;
  let tree;
  let action;
  const activeKey = `monthly-data-draft:${overrides.teamId || "SZ-test"}:${overrides.selectedMonth || "2026-08"}`;
  const storage = new Map(draft === undefined ? [] : [[activeKey, JSON.stringify(draft)]]);
  let refreshes = 0;
  const hooks = [];
  const effects = [];
  const timers = new Map();
  let timerId = 0;
  const same = (a, b) => a && b && a.length === b.length && a.every((item, i) => Object.is(item, b[i]));
  const react = {
    useState(initial) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = typeof initial === "function" ? initial() : initial;
      return [hooks[i], (value) => { const next = typeof value === "function" ? value(hooks[i]) : value; if (!Object.is(next, hooks[i])) { hooks[i] = next; dirty = true; } }];
    },
    useRef(initial) {
      const i = index++;
      return hooks[i] ||= { current: initial };
    },
    useMemo(factory, deps) {
      const i = index++;
      if (!same(hooks[i]?.deps, deps)) hooks[i] = { deps, value: factory() };
      return hooks[i].value;
    },
    useCallback(callback, deps) { return react.useMemo(() => callback, deps); },
    useEffect(callback, deps) {
      const i = index++;
      if (!same(hooks[i]?.deps, deps)) effects.push(() => { hooks[i]?.cleanup?.(); hooks[i] = { deps, cleanup: callback() }; });
    },
    useActionState(callback, initial) {
      const [state, setState] = react.useState(initial);
      action = async (form) => { const next = await callback(state, form); setState(next); return next; };
      return [state, action, pending];
    },
  };
  const window = {
    localStorage: {
      getItem(key) { if (readFails) throw new Error("Storage blocked"); return storage.get(key) ?? null; },
      setItem(key, value) { if (archiveFails && key.includes(":recovery:")) throw new Error("Quota exceeded"); storage.set(key, value); },
      removeItem(key) { storage.delete(key); },
    },
    confirm: () => true,
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const Form = compile("src/app/team/reward/MonthlyDataForm.tsx", {
    react,
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    "next/navigation": { useRouter: () => ({ refresh: () => { refreshes++; } }) },
    "@/lib/monthly-data": monthly,
    "@/lib/club-activities": activities,
    "@/lib/monthly-content": content,
  }, { window, HTMLButtonElement: TestButton }).default;
  const props = { action: async () => actionResult, teamId: "SZ-test", selectedMonth: "2026-08", monthlyStatus: "draft", initialOfficialRow: official, initialPlayers: [player], clubActivityItems: [activity], initialContentEntries: [], initialMonthlyRevision: "month-v2", initialSalaryRevision: "salary-v1", isMonthlyDataLocked: false, isSalaryLocked: false, canSaveSalaryScreenshots: true, isDataScreenshotRequired: true, ...overrides };
  function render() {
    let count = 0;
    do {
      dirty = false;
      index = 0;
      tree = Form(props);
      while (effects.length) effects.shift()();
      if (++count > 25) throw new Error("Render loop");
    } while (dirty);
  }
  function flush(delay) {
    for (const [id, timer] of [...timers]) if (timer.delay <= delay) { timers.delete(id); timer.callback(); }
    render();
  }
  render();
  flush(0);
  return {
    nodes: () => nodes(tree),
    flush,
    render,
    stored: () => storage.get(activeKey) ?? null,
    backups: () => [...storage].filter(([key]) => key.startsWith(`${activeKey}:recovery:`)).map(([, value]) => JSON.parse(value)),
    props,
    refreshes: () => refreshes,
    submit: async () => { const result = await action(new FormData()); render(); return result; },
    click: (label) => { const button = nodes(tree).find((node) => node.type === "button" && node.props.children === label); assert.ok(button, label); button.props.onClick(); render(); },
  };
}

test("content submit errors open page two, follow the grouped rows and clear when corrected without losing drafts", () => {
  const entries = ["a", "b", "c", "d", "e"].map((id) => ({
    ...content.emptyContentEntry(id, ["b", "e"].includes(id) ? "popular" : "designated"),
    claims: ["b", "e"].includes(id) ? ["hot_video"] : ["designated"],
    title: id, accountId: "official", url: `https://youtu.be/${id}`, publishedOn: "2026-08-01", views: "50000", durationSeconds: id === "d" ? "" : "300",
  }));
  const h = harness({ initialContentEntries: entries });
  const form = h.nodes().find((node) => node.type === "form" && node.props.noValidate);
  let prevented = false;
  form.props.onSubmitCapture({ currentTarget: { querySelectorAll: () => [] }, nativeEvent: { submitter: new TestButton("submit") }, preventDefault() { prevented = true; } });
  h.render();
  assert.equal(prevented, true);
  assert.equal(h.refreshes(), 0);
  assert.ok(h.nodes().some((node) => node.type === "button" && node.props["aria-current"] === "step" && node.props.children === "2. 動画・投稿実績"));
  const fields = h.nodes().find((node) => Array.isArray(node.props?.entries));
  assert.equal(fields.props.issues.length, 1);
  assert.equal(fields.props.issues[0].entryId, "d");
  assert.match(fields.props.issues[0].message, /「指定動画」3件目（d）/);
  assert.equal(h.nodes().filter((node) => node.props?.role === "alert").length, 1);
  const Component = compile("src/app/team/reward/MonthlyContentFields.tsx", {
    react: { useRef: () => ({ current: null }), useEffect() {} },
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    "@/lib/monthly-content": content,
  }).default;
  const ui = nodes(Component(fields.props));
  assert.equal(ui.find((node) => node.props?.id === "content-entry-d").props["aria-describedby"], "content-errors-d");
  assert.equal(ui.filter((node) => node.props?.id === "content-errors-d").length, 1);
  fields.props.onChange(entries.map((entry) => entry.id === "d" ? { ...entry, durationSeconds: "300" } : entry));
  h.render();
  assert.equal(h.nodes().filter((node) => node.props?.role === "alert").length, 0);
  h.flush(1000);
  assert.deepEqual(JSON.parse(h.stored()).contentEntries, JSON.parse(JSON.stringify(entries.map((entry) => entry.id === "d" ? { ...entry, durationSeconds: "300" } : entry))));
});

test("pending and reviewing submissions show withdrawal; approved records stay locked", () => {
  for (const status of ["draft", "returned", "submitted", "reviewing", "approved"]) {
    const locked = ["submitted", "reviewing", "approved"].includes(status);
    const h = harness({ monthlyStatus: status, isMonthlyDataLocked: locked });
    const panel = h.nodes().find((node) => node.props?.id === "monthly-submission-actions");
    const button = nodes(panel).find((node) => node.props?.value === "withdraw");
    assert.equal(Boolean(button), ["submitted", "reviewing"].includes(status));
    if (button) {
      assert.equal(button.props.disabled, false);
      assert.equal(button.props.formNoValidate, true);
    }
    assert.equal(h.nodes().find((node) => node.props?.value === "submit").props.disabled, locked);
    if (["reviewing", "approved"].includes(status)) assert.ok(nodes(panel).some((node) => typeof node.props?.children === "string" && node.props.children.includes("kiyo")));
  }
});

test("withdrawal confirms, does not validate incomplete submitted content, and respects cancellation and pending state", () => {
  for (const confirm of [true, false]) {
    const h = harness({ monthlyStatus: "submitted", isMonthlyDataLocked: true, selectedMonth: "2026-10" });
    const form = h.nodes().find((node) => node.type === "form" && node.props.noValidate);
    const dialog = h.nodes().find((node) => node.type === "dialog" && node.props["aria-labelledby"] === "withdrawal-title");
    let opened = false;
    dialog.props.ref.current = { showModal() { opened = true; }, close() { opened = false; } };
    let prevented = false;
    let sent = false;
    const submitter = new TestButton("withdraw");
    form.props.ref.current = { requestSubmit(button) {
      assert.equal(button, submitter);
      let blocked = false;
      form.props.onSubmitCapture({ nativeEvent: { submitter: button }, preventDefault() { blocked = true; } });
      sent = !blocked;
    } };
    form.props.onSubmitCapture({ nativeEvent: { submitter }, preventDefault() { prevented = true; } });
    h.render();
    assert.equal(prevented, true);
    assert.equal(opened, true);
    h.click(confirm ? "確認して取り消す" : "キャンセル");
    assert.equal(sent, confirm);
    assert.equal(opened, false);
  }
  const busy = harness({ monthlyStatus: "submitted", isMonthlyDataLocked: true, pending: true });
  assert.equal(busy.nodes().find((node) => node.props?.value === "withdraw").props.disabled, true);
});

test("reviewing withdrawal opens a staff-contact dialog without any submission", () => {
  const h = harness({ monthlyStatus: "reviewing", isMonthlyDataLocked: true });
  const form = h.nodes().find((node) => node.type === "form" && node.props.noValidate);
  const dialog = h.nodes().find((node) => node.type === "dialog" && node.props["aria-labelledby"] === "withdrawal-title");
  let opened = false;
  dialog.props.ref.current = { showModal() { opened = true; }, close() { opened = false; } };
  let prevented = false;
  form.props.onSubmitCapture({ nativeEvent: { submitter: new TestButton("withdraw") }, preventDefault() { prevented = true; } });
  h.render();
  assert.equal(prevented, true);
  assert.equal(opened, true);
  assert.ok(h.nodes().some((node) => typeof node.props?.children === "string" && /すでに審査中.*スタッフ（kiyo）/.test(node.props.children)));
  assert.equal(h.nodes().some((node) => node.props?.children === "確認して取り消す"), false);
  h.click("閉じる");
  assert.equal(opened, false);
  assert.equal(h.refreshes(), 0);
});

test("a server refusal after review starts opens a notice rather than a second confirmation", async () => {
  const h = harness({ monthlyStatus: "submitted", isMonthlyDataLocked: true, actionResult: { status: "error", actionType: "withdraw", message: "すでに審査中です。スタッフ（kiyo）までご連絡ください。" } });
  await h.submit();
  assert.equal(h.nodes().some((node) => node.props?.children === "確認して取り消す"), false);
  assert.ok(h.nodes().some((node) => node.props?.children === "閉じる"));
  assert.equal(h.refreshes(), 0);
});

test("withdrawal rebases the local monthly draft without clearing unsent salary and reopens editable", async () => {
  const salaryEdit = { ...player, salaryAmount: "1234" };
  const result = { status: "success", actionType: "withdraw", savedRevision: "withdrawn-v3", previousOtherRevision: "salary-v1", savedOtherRevision: "salary-v1", savedOfficialRow: official, savedPlayers: [player], savedActivities: [activity], savedContent: [] };
  const h = harness({ monthlyStatus: "submitted", isMonthlyDataLocked: true, initialPlayers: [salaryEdit], actionResult: result });
  const salaryFile = { value: "unsent-salary.png" };
  h.nodes().filter((node) => node.type === "form")[0].props.ref.current = { querySelectorAll: () => [salaryFile] };
  await h.submit();
  const draft = JSON.parse(h.stored());
  assert.equal(draft.monthlyRevision, "withdrawn-v3");
  assert.equal(draft.players[0].salaryAmount, "1234");
  assert.equal(salaryFile.value, "unsent-salary.png");
  assert.equal(draft.activities[0].imageUrl, activity.imageUrl);
  assert.equal(h.refreshes(), 1);
  const reopened = harness({ draft, initialMonthlyRevision: "withdrawn-v3" });
  assert.equal(reopened.nodes().find((node) => node.props?.value === "submit").props.disabled, false);
});

test("withdrawal preserves an old browser draft separately without locking the active form", async () => {
  const draft = { salaryRevision: "old", players: [{ ...player, salaryAmount: "100" }] };
  const h = harness({ draft, monthlyStatus: "submitted", isMonthlyDataLocked: true, actionResult: { status: "success", actionType: "withdraw", savedRevision: "withdrawn-v3" } });
  await h.submit();
  h.flush(350);
  assert.deepEqual(h.backups(), [draft]);
  assert.equal(JSON.parse(h.stored()).monthlyRevision, "withdrawn-v3");
});

test("legacy and outdated browser drafts cannot automatically replace saved club links or metrics", () => {
  for (const monthlyRevision of [undefined, "month-v1"]) {
    const draft = { monthlyRevision, salaryRevision: "salary-v1", officialRow: { ...official, youtubeVideoViews: "500000" }, activities: [activities.emptyClubActivityItem()], savedAt: 1 };
    const h = harness({ draft });
    assert.equal(h.nodes().find((node) => node.type?.name === "ClubActivitySection").props.activities[0].link, activity.link);
    assert.equal(JSON.parse(h.nodes().find((node) => node.props?.name === "official_row").props.value)[0].youtubeVideoViews, "1000000");
    assert.equal(h.nodes().find((node) => node.type === "button" && node.props.value === "draft").props.disabled, false);
    h.flush(350);
    assert.deepEqual(h.backups(), [JSON.parse(JSON.stringify(draft))]);
    assert.equal(JSON.parse(h.stored()).officialRow.youtubeVideoViews, official.youtubeVideoViews);
    assert.equal(h.nodes().some((node) => ["サーバーの内容を使用", "端末の入力を復元", "復元内容を破棄"].includes(node.props?.children)), false);
  }
});

test("Shorts repost column starts in October, is required for every account and preserves zero in drafts", () => {
  for (const month of ["2026-09", "2026-10", "2027-01"]) {
    const h = harness({ selectedMonth: month });
    const section = h.nodes().find((node) => node.type?.name === "MetricSection" && node.props.kind === "youtube");
    const field = section.props.fields.find((field) => field.key === "youtubeShortRepostCount");
    assert.equal(Boolean(field), month >= "2026-10");
    if (!field) continue;
    assert.equal(field.required, true);
    const inputs = nodes(section.type(section.props)).filter((node) => node.type === "input" && node.props["aria-label"]?.includes("共有数"));
    assert.equal(inputs.length, 2);
    for (const input of inputs) {
      assert.equal(input.props.required, true);
      assert.equal(input.props.min, "0");
      input.props.onChange({ target: { value: "0" } });
    }
    h.render();
    h.flush(350);
    assert.equal(JSON.parse(h.stored()).officialRow.youtubeShortRepostCount, "0");
    assert.equal(JSON.parse(h.stored()).players[0].youtubeShortRepostCount, "0");
    const restored = harness({ selectedMonth: month, draft: JSON.parse(h.stored()) });
    const yt = restored.nodes().find((node) => node.type?.name === "MetricSection" && node.props.kind === "youtube");
    assert.equal(yt.props.officialRow.youtubeShortRepostCount, "0");
    assert.equal(yt.props.players[0].youtubeShortRepostCount, "0");
    const draftButton = h.nodes().find((node) => node.type === "button" && node.props.value === "draft");
    assert.equal(draftButton.props.formNoValidate, true);
  }
});

test("YouTube likes explicitly label Shorts for official and player accounts without changing stored values", () => {
  const h = harness({
    initialOfficialRow: { ...official, youtubeLikeCount: "2137" },
    initialPlayers: [{ ...player, youtubeLikeCount: "416" }],
  });
  const section = h.nodes().find((node) => node.type?.name === "MetricSection" && node.props.kind === "youtube");
  const field = section.props.fields.find((field) => field.key === "youtubeLikeCount");
  assert.equal(field.label, "いいね数（YT Shortsのみ・月間）");
  assert.equal(field.shortLabel, "Shortsいいね数");
  const rendered = nodes(section.type(section.props));
  const header = rendered.find((node) => node.type === "th" && node.props.title === field.label);
  assert.ok(header);
  assert.ok(header.props.children.includes(field.shortLabel));
  const inputs = rendered.filter((node) => node.type === "input" && node.props["aria-label"]?.includes(field.label));
  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs.map((input) => input.props.value), ["2137", "416"]);
});

test("current local edits restore their links but keep server-owned images", () => {
  const h = harness({ draft: { monthlyRevision: "month-v2", salaryRevision: "salary-v1", activities: [{ ...activity, link: "https://example.test/unsent-edit", imageUrl: "" }] } });
  const restored = h.nodes().find((node) => node.type?.name === "ClubActivitySection").props.activities[0];
  assert.equal(restored.link, "https://example.test/unsent-edit");
  assert.equal(restored.imageUrl, activity.imageUrl);
});

test("outdated local content remains in recovery storage, not in the active form", () => {
  const draft = { activities: [{ ...activity, link: "https://example.test/old", imageUrl: "" }] };
  const h = harness({ draft });
  const restored = h.nodes().find((node) => node.type?.name === "ClubActivitySection").props.activities[0];
  assert.equal(restored.link, activity.link);
  assert.equal(restored.imageUrl, activity.imageUrl);
  assert.deepEqual(h.backups(), [draft]);
});

test("successful drafts update browser cache immediately, before refresh or the debounce", async () => {
  const saved = { ...activity, link: "https://example.test/confirmed", imageUrl: "https://example.test/new.png" };
  const h = harness({ actionResult: { status: "success", actionType: "draft", savedRevision: "month-v3", previousOtherRevision: "salary-v1", savedOtherRevision: "salary-v1", savedActivities: [saved] } });
  await h.submit();
  const cached = JSON.parse(h.stored());
  assert.equal(cached.activities[0].link, saved.link);
  assert.equal(cached.activities[0].imageUrl, saved.imageUrl);
  assert.equal(cached.monthlyRevision, "month-v3");
  assert.equal(h.refreshes(), 1);
  const reopened = harness({ draft: cached, initialMonthlyRevision: "month-v3", clubActivityItems: [saved] });
  assert.equal(reopened.nodes().find((node) => node.type?.name === "ClubActivitySection").props.activities[0].imageUrl, saved.imageUrl);
});

test("failed save retains form values and file selections and does not refresh", async () => {
  const h = harness({ actionResult: { status: "error", message: "Storage unavailable" } });
  const input = { value: "selected-image.png" };
  for (const node of h.nodes().filter((node) => node.type === "form")) node.props.ref.current = { querySelectorAll: () => [input] };
  await h.submit();
  assert.equal(input.value, "selected-image.png");
  assert.equal(h.nodes().find((node) => node.type?.name === "ClubActivitySection").props.activities[0].link, activity.link);
  assert.equal(h.refreshes(), 0);
});

test("salary save retains unsent club activities and does not bless stale monthly revisions", async () => {
  const h = harness({ actionResult: { status: "success", actionType: "salary_screenshots_draft", savedRevision: "salary-v2", previousOtherRevision: "month-newer-on-server", savedOtherRevision: "month-newer-on-server", savedActivities: [] } });
  await h.submit();
  const cached = JSON.parse(h.stored());
  assert.equal(cached.activities[0].link, activity.link);
  assert.equal(cached.monthlyRevision, "month-v2");
  assert.equal(cached.salaryRevision, "salary-v2");
});

test("blocked local storage does not permanently disable server draft saving", () => {
  const h = harness({ readFails: true });
  assert.equal(h.nodes().find((node) => node.type === "button" && node.props.value === "draft").props.disabled, false);
  assert.ok(h.nodes().some((node) => typeof node.props?.children === "string" && node.props.children.includes("端末の一時保存を読み込めません")));
});

test("failed recovery backup preserves the original cache and still permits a server save", async () => {
  const draft = { monthlyRevision: "old", activities: [activity] };
  const h = harness({ draft, archiveFails: true, actionResult: { status: "success", actionType: "draft", savedRevision: "month-v3" } });
  assert.equal(h.nodes().find((node) => node.props?.value === "draft").props.disabled, false);
  h.flush(350);
  await h.submit();
  assert.equal(h.stored(), JSON.stringify(draft));
  assert.equal(h.refreshes(), 1);
});

test("compression never replaces a newer file selection or silently ignores a new attachment", async () => {
  const { compressFormImages } = compile("src/app/team/reward/MonthlyDataForm.tsx", {}, {}, "\nexport { compressFormImages };\n");
  const first = new File(["a"], "first.png", { type: "image/png" });
  const second = new File(["b"], "second.png", { type: "image/png" });
  for (const add of [false, true]) {
    const input = { files: [first] };
    const inputs = [input];
    const pending = compressFormImages([{ input, file: first }], { querySelectorAll: () => inputs });
    if (add) inputs.push({ files: [second] });
    else input.files = [second];
    await assert.rejects(pending, /添付内容が変更/);
    assert.equal(input.files[0], add ? first : second);
  }
});

test("current local restoration keeps the latest server metric and salary attachments", () => {
  const saved = { ...player, xScreenshotUrl: "https://example.test/new-x", salaryScreenshotUrl: "https://example.test/new-salary" };
  const h = harness({ initialPlayers: [saved], draft: { monthlyRevision: "month-v2", salaryRevision: "salary-v1", players: [{ ...saved, xScreenshotUrl: "https://example.test/old-x", salaryScreenshotUrl: "https://example.test/old-salary" }] } });
  const restored = JSON.parse(h.nodes().find((node) => node.props?.name === "player_rows").props.value)[0];
  assert.equal(restored.xScreenshotUrl, saved.xScreenshotUrl);
  assert.equal(restored.salaryScreenshotUrl, saved.salaryScreenshotUrl);
});

test("roster replacements never inherit another member's browser draft by row position", () => {
  const member = (id, name, metrics = {}) => ({ ...monthly.emptyMonthlyPlayerRow(id), playerId: id, playerHandle: name, playerName: `ZETA_${name}`, ...metrics });
  const kznk = member("kznk", "Kznk");
  const pine = member("pine", "Pine");
  const silk = member("silk", "Silk");
  const h = harness({
    initialPlayers: [kznk, pine, silk],
    draft: { monthlyRevision: "month-v2", salaryRevision: "salary-v1", players: [
      member("rose", "Rose", { xTweetCount: "12", salaryAmount: "100" }),
      member("miraik", "MiraiK", { xTweetCount: "23", salaryAmount: "200" }),
      member("kznk", "Kznk", { xTweetCount: "0", youtubeVideoViews: "456" }),
    ] },
  });
  const restored = JSON.parse(h.nodes().find((node) => node.props?.name === "player_rows").props.value);
  assert.deepEqual(restored.map((row) => row.playerName), ["ZETA_Kznk", "ZETA_Pine", "ZETA_Silk"]);
  assert.equal(restored[0].xTweetCount, "0");
  assert.equal(restored[0].youtubeVideoViews, "456");
  assert.deepEqual(restored[1], pine);
  assert.deepEqual(restored[2], silk);
  h.flush(350);
  assert.deepEqual(JSON.parse(h.stored()).players, restored);
});

test("restored metrics use stable IDs and the current roster's display metadata", () => {
  const current = { ...player, playerHandle: "Updated", playerName: "ZETA_Updated", playerReading: "Updated reading", playerPosition: "Coach", playerRole: "Coach" };
  const h = harness({ initialPlayers: [current], draft: {
    monthlyRevision: "month-v2", salaryRevision: "salary-v1",
    players: [{ ...player, id: "old-row", playerHandle: "Old", xTweetCount: "17", salaryAmount: "0" }],
  } });
  const restored = JSON.parse(h.nodes().find((node) => node.props?.name === "player_rows").props.value)[0];
  for (const key of ["id", "playerId", "playerHandle", "playerName", "playerReading", "playerPosition", "playerRole"]) assert.equal(restored[key], current[key]);
  assert.equal(restored.xTweetCount, "17");
  assert.equal(restored.salaryAmount, "0");
});

test("conflicting player IDs cannot match by name; unique legacy names still restore", () => {
  for (const draftId of ["other-player", ""]) {
    const current = { ...player, playerHandle: "Player" };
    const h = harness({ initialPlayers: [current], draft: {
      monthlyRevision: "month-v2", salaryRevision: "salary-v1",
      players: [{ ...current, playerId: draftId, xTweetCount: "99" }],
    } });
    const restored = JSON.parse(h.nodes().find((node) => node.props?.name === "player_rows").props.value)[0];
    assert.equal(restored.playerId, current.playerId);
    assert.equal(restored.xTweetCount, draftId ? current.xTweetCount : "99");
  }
});

test("monthly and salary draft revisions restore independently without cross-locking", () => {
  for (const currentMonthly of [true, false]) {
    const draft = { monthlyRevision: currentMonthly ? "month-v2" : "old", salaryRevision: currentMonthly ? "old" : "salary-v1", players: [{ ...player, xTweetCount: "77", salaryAmount: "1234" }] };
    const h = harness({ draft });
    const restored = JSON.parse(h.nodes().find((node) => node.props?.name === "player_rows").props.value)[0];
    assert.equal(restored.xTweetCount, currentMonthly ? "77" : player.xTweetCount);
    assert.equal(restored.salaryAmount, currentMonthly ? player.salaryAmount : "1234");
    assert.equal(h.nodes().find((node) => node.props?.value === "draft").props.disabled, false);
    assert.equal(h.nodes().find((node) => node.type?.name === "SalarySection").props.canSubmit, true);
    assert.deepEqual(h.backups(), [draft]);
  }
});
