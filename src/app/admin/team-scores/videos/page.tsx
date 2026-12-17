import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getAdminSession } from "@/lib/admin-auth";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { addMonths, buildMonthOptions, getCurrentMonthValue } from "@/lib/month-options";
import { collectIncentiveWorks, incentiveStartMonth } from "@/lib/incentive-score";
import { parseMonthlyPlayerRows } from "@/lib/monthly-data";
import { parseMonthlyContent } from "@/lib/monthly-content";
import { legacyDesignatedForMonth, type LegacyDesignatedSource } from "@/lib/legacy-designated";
import VideoTable, { type VideoTeam } from "./VideoTable";

export const dynamic = "force-dynamic";

async function loadVideoTeams(month: string): Promise<VideoTeam[]> {
  const db = createSupabaseServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL || "");
  const historical = /^2026-0[789]$/.test(month);
  // Pending submissions are visible for inspection, never passed to the score workspace.
  const [teams, submissions, legacy] = await Promise.all([
    db.from("teams").select("id,short_name,name,is_active").order("short_name"),
    db.from("monthly_data_submissions")
      .select("team_id,status,player_rows,content_entries")
      .eq("target_month", month)
      .in("status", ["submitted", "reviewing", "returned", "approved"]),
    historical
      ? db.from("team_incentive_designated_sources").select("team_id,sources").eq("target_month", month)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (teams.error || submissions.error || legacy.error)
    throw new Error("视频清单读取失败，请稍后重试。");

  return teams.data.flatMap((team) => {
    const records = submissions.data.filter((row) => row.team_id === team.id);
    const code = team.short_name || team.name;
    const info = { code, name: team.name || code };
    if (!records.length) return team.is_active ? [{ ...info, status: "not_submitted", videos: [] }] : [];
    if (records.length > 1) throw new Error(code + " 存在重复月数据，请先核查。");
    const submission = records[0];
    const saved = legacy.data?.find((row) => row.team_id === team.id);
    if (historical && !saved) throw new Error(code + " 历史指定视频来源缺失，请先核查。");
    const sources = legacyDesignatedForMonth(month,
      ((saved?.sources || []) as LegacyDesignatedSource[]).filter((source) => source.team === code),
    );
    const { videos } = collectIncentiveWorks(
      month,
      parseMonthlyContent(submission.content_entries),
      parseMonthlyPlayerRows(submission.player_rows),
      sources,
    );
    return [{ ...info, status: submission.status, videos }];
  });
}

export default async function DesignatedVideosPage({ searchParams }: {
  searchParams: Promise<{ month?: string; team?: string }>;
}) {
  if (!(await getAdminSession())) redirect("/admin/login");
  const query = await searchParams;
  const current = getCurrentMonthValue();
  const months: string[] = [];
  for (let m = current; m >= incentiveStartMonth; m = addMonths(m, -1)) months.push(m);
  const month = query.month && months.includes(query.month) ? query.month : months[1] || months[0] || current;
  let teams: VideoTeam[] = [];
  let error = "";
  try {
    teams = await loadVideoTeams(month);
  } catch (err) {
    error = err instanceof Error ? err.message : "视频清单读取失败。";
  }

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-7 text-white sm:px-8 lg:px-10">
      <div className="mx-auto max-w-[1680px]">
        <nav className="flex flex-wrap items-center gap-5 text-sm text-slate-400">
          <Link href={`/admin/team-scores?month=${month}`} className="inline-flex items-center gap-2 hover:text-white">
            <ArrowLeft size={16} /> 内容激励评分
          </Link>
          <Link href={`/admin/reviews?month=${month}`} className="hover:text-white">提交审核</Link>
        </nav>
        <VideoTable
          key={month}
          month={month}
          months={buildMonthOptions(months, { includeRelativeMonths: false })}
          teams={teams}
          initialTeam={teams.find((team) => team.code === query.team)?.code || ""}
          error={error}
        />
      </div>
    </main>
  );
}
