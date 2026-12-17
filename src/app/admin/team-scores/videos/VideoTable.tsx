"use client";

import { useState } from "react";
import { Download, ExternalLink, Search } from "lucide-react";
import type { DesignatedVideo } from "@/lib/incentive-score";
import type { MonthOption } from "@/lib/month-options";
import { getMonthlyAdminStatusLabel } from "@/lib/monthly-data";
import { videoWorkbook } from "./video-export";

export type VideoTeam = {
  code: string;
  name: string;
  status: string;
  videos: DesignatedVideo[];
};

const control = "h-10 min-w-0 rounded-md border border-slate-600 bg-slate-900 px-3 text-sm text-white focus:border-sky-400";
const statuses = ["submitted", "reviewing", "returned", "approved"];
const statusColors: Record<string, string> = {
  submitted: "text-amber-200", reviewing: "text-orange-300",
  returned: "text-rose-300", approved: "text-emerald-300",
};

export default function VideoTable({ month, months, teams, initialTeam, error }: {
  month: string;
  months: MonthOption[];
  teams: VideoTeam[];
  initialTeam: string;
  error: string;
}) {
  const [team, setTeam] = useState(initialTeam);
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [exceptions, setExceptions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [exportError, setExportError] = useState(false);
  const search = query.trim().toLowerCase();
  const selected = teams.find((item) => item.code === team);
  const rows = (selected ? [selected] : teams)
    .filter((item) => !status || item.status === status)
    .flatMap(({ code, name, status, videos }) => videos.map((video) => ({ ...video, code, name, status })))
    .filter((row) => (!kind || row.kind === kind) && (!exceptions || row.issue) &&
      (!search || [row.code, row.name, row.title, row.url, row.account].some((text) => text.toLowerCase().includes(search))));
  const valid = rows.filter((row) => !row.issue);
  const long = valid.filter((row) => row.kind === "长视频").length;
  const excluded = rows.length - valid.length;

  async function download() {
    setBusy(true);
    setExportError(false);
    try {
      const buffer = await videoWorkbook(month, rows);
      const url = URL.createObjectURL(new Blob([buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `指定動画_${month}${team ? "_" + team : ""}.xlsx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      setExportError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-4 py-6">
        <div className="flex flex-wrap items-center gap-4">
          <h1 className="text-2xl font-bold sm:text-3xl">指定视频核对表</h1>
          <form action="/admin/team-scores/videos">
            {team && <input type="hidden" name="team" value={team} />}
            <select name="month" aria-label="月份" defaultValue={month} className={control}
              onChange={(e) => e.currentTarget.form?.requestSubmit()}>
              {months.map(({ label, value }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </form>
        </div>
        <button type="button" onClick={download} disabled={busy || !rows.length}
          className="inline-flex h-10 items-center gap-2 rounded-md bg-sky-300 px-4 text-sm font-semibold text-slate-950 hover:bg-sky-200 disabled:opacity-50">
          <Download size={16} /> {busy ? "正在导出…" : `导出视频清单（${rows.length}）`}
        </button>
      </header>
      {exportError && <p role="alert" className="mb-4 text-rose-300">Excel 导出失败，请重试。</p>}
      {error ? <p role="alert" className="text-rose-300">{error}</p> : (
        <>
          <div className="flex flex-wrap items-center gap-3 border-y border-slate-700 py-4">
            <select aria-label="战队" className={control + " max-w-full"} value={team} onChange={(e) => setTeam(e.target.value)}>
              <option value="">全部战队</option>
              {teams.map((item) => <option key={item.code} value={item.code}>{item.code} · {item.name}（{item.videos.length}）</option>)}
            </select>
            <select aria-label="视频类型" className={control} value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">全部类型</option>
              <option>长视频</option><option>Shorts</option>
            </select>
            <select aria-label="月数据状态" className={control} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">全部状态</option>
              {statuses.map((value) => <option key={value} value={value}>{getMonthlyAdminStatusLabel(value)}</option>)}
            </select>
            <label className="relative min-w-0 flex-1 basis-56">
              <Search size={16} className="absolute top-3 left-3 text-slate-400" />
              <input type="search" aria-label="搜索视频" placeholder="搜索标题、投稿者或链接" value={query}
                onChange={(e) => setQuery(e.target.value)} className={control + " w-full pl-9"} />
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" className="size-4 accent-sky-400" checked={exceptions} onChange={(e) => setExceptions(e.target.checked)} />
              仅看未计数
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 py-4 text-sm text-slate-300" aria-live="polite">
            <p>共 {rows.length} 条 · 长视频 {long} · Shorts {valid.length - long}
              {excluded > 0 && <span className="text-amber-200"> · 未计数 {excluded}</span>}
            </p>
            <p className="text-xs text-slate-400">按筛选结果统计，含未通过记录。B 加分以月数据已通过且 A ≥ 45 分为准。</p>
          </div>
          <div className="max-h-[68vh] overflow-auto border-y border-slate-700">
            <table className="w-full min-w-[990px] text-left text-sm">
              <thead className="sticky top-0 z-10 bg-slate-800 text-slate-300">
                <tr>{["战队", "类型", "视频内容", "视频链接", "投稿者", "发布日期", "月数据状态", "数量核对"].map((label) =>
                  <th scope="col" key={label} className="px-3 py-3 whitespace-nowrap">{label}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {rows.map((row, index) => (
                  <tr key={index} className="hover:bg-slate-900 [&>td]:px-3 [&>td]:py-3">
                    <th scope="row" className="max-w-44 px-3 py-3">
                      {row.code}
                      {row.name !== row.code && <span className="block truncate text-xs font-normal text-slate-400" title={row.name}>{row.name}</span>}
                    </th>
                    <td className={row.kind === "Shorts" ? "text-teal-200" : "text-sky-200"}>{row.kind}</td>
                    <td className="min-w-44 max-w-72 break-words">{row.title || "未命名"}</td>
                    <td className="max-w-60">
                      {row.url ? <a href={row.url} target="_blank" rel="noopener noreferrer"
                        className="flex items-center gap-2 text-sky-300 underline underline-offset-4 visited:text-violet-300 hover:text-sky-100"
                        title={row.url} aria-label={row.code + " " + row.title + " " + row.url}>
                        <span className="truncate">{row.url.replace(/^https?:\/\/(www\.)?/, "")}</span>
                        <ExternalLink size={14} className="shrink-0" />
                      </a> : "无有效链接"}
                    </td>
                    <td className="max-w-44 break-words">{row.account || "—"}</td>
                    <td className="whitespace-nowrap tabular-nums text-slate-300">{row.publishedOn || "—"}</td>
                    <td className={statusColors[row.status]}>{getMonthlyAdminStatusLabel(row.status)}</td>
                    <td className={row.issue ? "max-w-48 text-amber-200" : "text-slate-400"}>
                      {row.issue ? "未计数：" + row.issue : "计 1 条"}{row.source !== "网站" && " · " + row.source}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && <p className="py-12 text-center text-sm text-slate-400">
              {selected && !selected.videos.length ? selected.code + " · 月数据" + getMonthlyAdminStatusLabel(selected.status) + "，暂无指定视频。" : "没有符合条件的指定视频。"}
            </p>}
          </div>
        </>
      )}
    </>
  );
}
