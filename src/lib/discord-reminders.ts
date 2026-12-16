import type { SupabaseClient } from "@supabase/supabase-js";
import { readReminderSubmissionState } from "./submission-reminder-policy";

export const REMINDER_SUBMISSION_URL =
  "https://team-settlement-system.vercel.app/team/login";

export type DiscordReminderTeam = {
  id: string;
  name: string | null;
  short_name: string | null;
  discord_webhook_url: string | null;
  discord_mention_text: string | null;
};

export type DiscordReminderKind =
  | "monthly_data"
  | "monthly_salary_screenshot"
  | "project_submission"
  | "monthly_data_returned"
  | "monthly_salary_screenshot_returned"
  | "project_submission_returned";

export type DiscordReminderResult =
  | "sent"
  | "wouldSend"
  | "skipped"
  | "failed"
  | "missingWebhook";

const SENDING_LOG_TTL_MS = 5 * 60 * 1000;

export type DiscordReminderContent = string | ((status: string) => string);
export type DiscordReminderSource = "scheduled" | "manual" | "project_created" | "review_return";

export function buildSubmissionReminderMessage({
  team,
  targetLabel,
  deadlineAt,
  statusLabel,
  now = new Date(),
}: {
  team: DiscordReminderTeam;
  targetLabel: string;
  deadlineAt: string | null;
  statusLabel?: string;
  now?: Date;
}) {
  const mention = formatDiscordMention(team.discord_mention_text);
  const deadline = deadlineAt ? new Date(deadlineAt) : null;
  const hasValidDeadline = deadline && !Number.isNaN(deadline.getTime());
  const isOverdue = hasValidDeadline ? now.getTime() > deadline.getTime() : false;
  const daysUntil = hasValidDeadline ? Math.max(0, getTokyoDayDiff(now, deadline)) : null;
  const targetText = isOverdue ? `**${targetLabel}**` : targetLabel;
  const baseLines = [
    ...(mention ? [mention] : []),
    "お疲れ様です。",
    "提出リマインドBotです。資料提出についてのお知らせです。",
    "",
    `${formatTeamName(team)} の ${targetText} につきまして、`,
    "まだご提出が確認できておりません。",
    "",
    `提出期限：${hasValidDeadline ? formatReminderDateTime(deadlineAt) : "未設定"}`,
    `現在の状態：${statusLabel || "未提出"}`,
    "",
  ];

  if (isOverdue) {
    return [
      ...baseLines,
      "提出期限を過ぎております。",
      "お手数ですが、至急以下の管理ページよりご提出をお願いいたします。",
      REMINDER_SUBMISSION_URL,
    ].join("\n");
  }

  return [
    ...baseLines,
    "お手数ですが、以下の管理ページよりご提出をお願いいたします。",
    REMINDER_SUBMISSION_URL,
    ...(daysUntil === null
      ? []
      : ["", `提出期限まであと ${daysUntil}日 です。`]),
  ].join("\n");
}

export function buildReturnReminderMessage({
  team,
  targetLabel,
  returnReason,
}: {
  team: DiscordReminderTeam;
  targetLabel: string;
  returnReason?: string | null;
}) {
  const mention = formatDiscordMention(team.discord_mention_text);
  const reason =
    String(returnReason || "").trim() ||
    "管理者より修正依頼があります。詳細は提出画面をご確認ください。";

  return [
    ...(mention ? [mention] : []),
    "お疲れ様です。",
    "提出リマインドBotです。ご提出いただいた資料について確認事項がございます。",
    "",
    `${formatTeamName(team)} の **${targetLabel}** につきまして、`,
    "審査の結果、差し戻しとなりました。",
    "",
    "差し戻し理由：",
    reason,
    "",
    "お手数ですが、以下のページより内容をご確認のうえ、修正・再提出をお願いいたします。",
    REMINDER_SUBMISSION_URL,
    "",
    "現在の状態：差し戻し（再提出待ち）",
  ].join("\n");
}

export async function sendDiscordReminderOnce({
  supabase,
  team,
  reminderType,
  itemId,
  targetMonth,
  reminderKey,
  content,
  dryRun,
  source = getReminderSource(reminderType, reminderKey),
}: {
  supabase: SupabaseClient;
  team: DiscordReminderTeam;
  reminderType: DiscordReminderKind;
  itemId: string;
  targetMonth: string | null;
  reminderKey: string;
  content: DiscordReminderContent;
  dryRun: boolean;
  source?: DiscordReminderSource;
}): Promise<DiscordReminderResult> {
  if (!team.discord_webhook_url) {
    return "missingWebhook";
  }

  const now = new Date();
  const scheduled = source === "scheduled";
  if (scheduled && getScheduledReminderSkipReason(now)) return "skipped";

  const { data: existing, error: existingError } = await supabase
    .from("discord_reminder_logs")
    .select("id, delivery_status, sent_at")
    .eq("team_id", team.id)
    .eq("reminder_type", reminderType)
    .eq("item_id", itemId)
    .eq("reminder_key", reminderKey)
    .maybeSingle();

  if (existingError) {
    return "failed";
  }

  if (existing?.delivery_status === "sent") {
    return "skipped";
  }

  if (
    existing?.delivery_status === "sending" &&
    (scheduled || isFreshSendingLog(existing.sent_at, now))
  ) {
    return "skipped";
  }

  if (scheduled) {
    const { start, end } = getTokyoDayRange(now);
    const { data: sameDaySent, error: sameDaySentError } = await supabase
      .from("discord_reminder_logs")
      .select("id")
      .eq("team_id", team.id)
      .eq("reminder_type", reminderType)
      .eq("item_id", itemId)
      .eq("delivery_status", "sent")
      .gte("sent_at", start)
      .lt("sent_at", end)
      .limit(1)
      .maybeSingle();

    if (sameDaySentError) {
      return "failed";
    }

    if (sameDaySent) {
      return "skipped";
    }
  }

  const readState = () => readReminderSubmissionState({ supabase, teamId: team.id, reminderType, itemId, targetMonth, scheduled });
  let state = await readState();
  let checkedAt = new Date().toISOString();
  const renderContent = () => typeof content === "function" ? content(state.status || "") : content;
  let message = state.outcome === "send" ? renderContent() : "";

  if (dryRun) return state.outcome === "send" ? "wouldSend" : state.outcome === "skip" ? "skipped" : "failed";

  const reservePayload = {
    team_id: team.id,
    reminder_type: reminderType,
    item_id: itemId,
    target_month: targetMonth,
    reminder_key: reminderKey,
    message,
    delivery_status: state.outcome === "send" ? "sending" : state.outcome === "skip" ? "skipped" : "failed",
    error_message: state.outcome === "error" ? state.error || state.reason : null,
    sent_at: now.toISOString(),
    source,
    status_before_send: state.status,
    checked_at: checkedAt,
    skip_reason: state.outcome === "send" ? null : state.reason,
  };
  // Claim a skipped/failed log only if another worker hasn't changed it.
  const reserveResult = existing
    ? await supabase
        .from("discord_reminder_logs")
        .update(reservePayload)
        .eq("id", existing.id)
        .eq("delivery_status", existing.delivery_status)
        .eq("sent_at", existing.sent_at)
        .select("id")
        .maybeSingle()
    : await supabase
        .from("discord_reminder_logs")
        .insert(reservePayload)
        .select("id")
        .maybeSingle();

  if (reserveResult.error) {
    console.error("Discord reminder log reservation failed", { teamId: team.id, itemId, error: reserveResult.error.message });
    return isUniqueConstraintError(reserveResult.error) ? "skipped" : "failed";
  }

  const logId = reserveResult.data?.id;
  if (!logId) return existing ? "skipped" : "failed";

  if (state.outcome !== "send") return state.outcome === "skip" ? "skipped" : "failed";

  // Approval may change while a batch is running or while reserving its delivery log.
  state = await readState();
  const dispatchTime = new Date();
  checkedAt = dispatchTime.toISOString();
  const timeSkip = scheduled && getScheduledReminderSkipReason(dispatchTime);
  if (timeSkip && state.outcome === "send") {
    state = { ...state, outcome: "skip", reason: timeSkip };
  }
  if (state.outcome !== "send") {
    const { error } = await supabase.from("discord_reminder_logs").update({
      delivery_status: state.outcome === "skip" ? "skipped" : "failed",
      status_before_send: state.status,
      checked_at: checkedAt,
      skip_reason: state.reason,
      error_message: state.outcome === "error" ? state.error || state.reason : null,
    }).eq("id", logId);
    return error || state.outcome === "error" ? "failed" : "skipped";
  }
  message = renderContent();

  let ok = false;
  let errorMessage: string | null = null;

  try {
    const response = await fetch(String(team.discord_webhook_url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: message }),
    });
    ok = response.ok;
    errorMessage = ok ? null : await response.text();
  } catch (error) {
    errorMessage =
      error instanceof Error ? error.message : "Discord webhook request failed.";
  }

  const { error: logError } = await supabase
    .from("discord_reminder_logs")
    .update({
      message,
      delivery_status: ok ? "sent" : "failed",
      error_message: errorMessage,
      sent_at: new Date().toISOString(),
      status_before_send: state.status,
      checked_at: checkedAt,
      skip_reason: null,
    })
    .eq("id", logId);

  if (logError) {
    return "failed";
  }

  return ok ? "sent" : "failed";
}

function getReminderSource(kind: DiscordReminderKind, key: string): DiscordReminderSource {
  if (key.startsWith("manual-")) return "manual";
  if (key === "project-created") return "project_created";
  if (kind.endsWith("_returned")) return "review_return";
  return "scheduled";
}

export function formatDiscordMention(value: string | null | undefined) {
  const rawMention = String(value || "").trim();

  if (!rawMention) {
    return null;
  }

  const mentions = rawMention
    .split(/[\s,，、;；]+/)
    .map(formatDiscordMentionPart)
    .filter(Boolean);

  return Array.from(new Set(mentions)).join(" ") || null;
}

function formatDiscordMentionPart(value: string) {
  const mention = value.trim();

  if (!mention) {
    return "";
  }

  const userMention = mention.match(/^<@!?(\d{5,})>$/);

  if (userMention) {
    return `<@${userMention[1]}>`;
  }

  if (/^<@&\d{5,}>$/.test(mention)) {
    return mention;
  }

  if (/^\d{5,}$/.test(mention)) {
    return `<@${mention}>`;
  }

  return mention;
}

export function formatTeamName(team: Pick<DiscordReminderTeam, "short_name" | "name">) {
  return team.short_name || team.name || "戦隊";
}

export function formatReminderDateTime(value: string | null) {
  if (!value) {
    return "-";
  }

  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export function formatReminderMonth(value: string | null) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})/);

  if (!match) {
    return value || "対象月";
  }

  return `${match[1]}年${match[2]}`;
}

export function getTokyoDateKey(date: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value || "1970";
  const month = parts.find((part) => part.type === "month")?.value || "01";
  const day = parts.find((part) => part.type === "day")?.value || "01";

  return `${year}-${month}-${day}`;
}

export function getTokyoDayDiff(from: Date, to: Date) {
  return toUtcDayNumber(to) - toUtcDayNumber(from);
}

export function getScheduledReminderSkipReason(date: Date) {
  const weekday = new Date(`${getTokyoDateKey(date)}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return "weekend";
  // JST is UTC+9 year-round. Allow the full 10:00-10:59 scheduling window.
  return date.getUTCHours() === 1 ? null : "outside_sending_hours";
}

function toUtcDayNumber(date: Date) {
  const [year, month, day] = getTokyoDateKey(date).split("-").map(Number);

  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

function getTokyoDayRange(date: Date) {
  const [year, month, day] = getTokyoDateKey(date).split("-").map(Number);
  const startMs = Date.UTC(year, month - 1, day) - 9 * 60 * 60 * 1000;

  return {
    start: new Date(startMs).toISOString(),
    end: new Date(startMs + 24 * 60 * 60 * 1000).toISOString(),
  };
}

function isFreshSendingLog(value: string | null | undefined, now: Date) {
  const timestamp = new Date(String(value || "")).getTime();

  return (
    Number.isFinite(timestamp) &&
    now.getTime() - timestamp >= 0 &&
    now.getTime() - timestamp < SENDING_LOG_TTL_MS
  );
}

function isUniqueConstraintError(error: { code?: string; message?: string }) {
  return (
    error.code === "23505" ||
    String(error.message || "").toLowerCase().includes("duplicate key")
  );
}
