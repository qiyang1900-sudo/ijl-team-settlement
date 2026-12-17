import { createSupabaseServerClient } from "@/lib/supabase-server";
import { redirect } from "next/navigation";
import { getAdminStatusLabel, isApprovedLike } from "@/lib/status-labels";
import {
  calculateTaxAmount,
  formatTaxRate,
  getReportTotalAmountFromRows,
  getTaxRateFromRows,
} from "@/lib/tax-rate";
import {
  getReportScreenshotOrder,
  getReportScreenshotRowNumber,
  REPORT_SCREENSHOT_FILE_CATEGORY,
} from "@/lib/report-screenshots";
import { sendProjectReturnReminder } from "@/lib/return-reminders";
import ImagePreview from "./ImagePreview";
import ReportExportButtons from "./ReportExportButtons";
import { getInvoiceUploadFolderId, getInvoiceUploadUrl } from "@/lib/invoice-upload-links";
import { hasConfirmedInvoice, isInvoiceOnlyProject } from "@/lib/project-labels";

type ProjectInfo = {
  id?: string | null;
  title?: string | null;
  description?: string | null;
  template_type?: string | null;
  deadline_at?: string | null;
  edit_deadline_at?: string | null;
  status?: string | null;
};

type TeamInfo = {
  id?: string | null;
  name?: string | null;
  short_name?: string | null;
};

type ProjectTeamDetail = {
  id: string;
  status: string;
  submitted_at?: string | null;
  returned_at?: string | null;
  approved_at?: string | null;
  exported_at?: string | null;
  return_reason?: string | null;
  admin_note?: string | null;
  projects?: ProjectInfo | ProjectInfo[] | null;
  teams?: TeamInfo | TeamInfo[] | null;
};

type SettlementSummaryRow = {
  id: string;
  payment_content?: string | null;
  delivery_due_date?: string | null;
};

type SettlementDetailRow = {
  id: string;
  row_number?: number | string | null;
  service_item?: string | null;
  quantity?: string | number | null;
  unit_price?: string | number | null;
  subtotal?: string | number | null;
  note?: string | null;
};

type ReportRow = {
  id: string;
  row_number?: number | string | null;
  item_content?: string | null;
  category_type?: string | null;
  amount?: string | number | null;
  link_url?: string | null;
  implementation_date?: string | null;
};

type SubmissionFileRow = {
  id: string;
  file_category?: string | null;
  file_url?: string | null;
  file_name?: string | null;
  note?: string | null;
};

type ReviewLogRow = {
  id: string;
  action?: string | null;
  comment?: string | null;
  created_at?: string | null;
};

async function approveSubmission(formData: FormData) {
  "use server";

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error("Supabase 环境变量没有设置成功");
  }

  const supabase = createSupabaseServerClient(supabaseUrl, supabaseAnonKey);

  const projectTeamId = String(formData.get("project_team_id") || "");

  const { error } = await supabase
    .from("project_teams")
    .update({
      status: "approved",
      approved_at: new Date().toISOString(),
      return_reason: null,
    })
    .eq("id", projectTeamId);

  if (error) {
    throw new Error(error.message);
  }

  await supabase.from("review_logs").insert({
    project_team_id: projectTeamId,
    action: "approved",
    comment: "审核通过",
  });

  redirect("/admin/reviews");
}

async function returnSubmission(formData: FormData) {
  "use server";

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error("Supabase 环境变量没有设置成功");
  }

  const supabase = createSupabaseServerClient(supabaseUrl, supabaseAnonKey);

  const projectTeamId = String(formData.get("project_team_id") || "");
  const returnReason = String(formData.get("return_reason") || "");

  const { error } = await supabase
    .from("project_teams")
    .update({
      status: "returned",
      returned_at: new Date().toISOString(),
      return_reason: returnReason,
    })
    .eq("id", projectTeamId);

  if (error) {
    throw new Error(error.message);
  }

  await supabase.from("review_logs").insert({
    project_team_id: projectTeamId,
    action: "returned",
    comment: returnReason || "退回修改",
  });

  await sendProjectReturnReminder({
    supabase,
    projectTeamId,
    returnReason,
  });

  redirect("/admin/reviews");
}

export default async function AdminSubmissionDetailPage({
  params,
}: {
  params: Promise<{ projectId: string; projectTeamId: string }>;
}) {
  const { projectTeamId } = await params;

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    return (
      <main className="min-h-screen bg-slate-950 p-10 text-white">
        <h1 className="text-3xl font-bold">提交详情</h1>
        <p className="mt-4 text-red-400">Supabase 环境变量没有设置成功。</p>
      </main>
    );
  }

  const supabase = createSupabaseServerClient(supabaseUrl, supabaseAnonKey);

  const { data: projectTeam, error: projectTeamError } = await supabase
    .from("project_teams")
    .select(
      `
      id,
      status,
      submitted_at,
      returned_at,
      approved_at,
      exported_at,
      return_reason,
      admin_note,
      projects (
        id,
        title,
        description,
        template_type,
        deadline_at,
        edit_deadline_at,
        status
      ),
      teams (
        id,
        name,
        short_name
      )
    `
    )
    .eq("id", projectTeamId)
    .single();

  const safeProjectTeam = projectTeam as unknown as ProjectTeamDetail;
  const project = normalizeRelation(safeProjectTeam?.projects);
  const team = normalizeRelation(safeProjectTeam?.teams);
  const invoiceOnly = isInvoiceOnlyProject(project?.template_type);
  const { data: companyInfo } = invoiceOnly ? { data: null } : await supabase
    .from("submission_company_info")
    .select("*")
    .eq("project_team_id", projectTeamId)
    .maybeSingle();

  const { data: summaryRows } = invoiceOnly ? { data: [] } : await supabase
    .from("settlement_summary_rows")
    .select("*")
    .eq("project_team_id", projectTeamId)
    .order("row_number", { ascending: true });

  const { data: detailRows } = invoiceOnly ? { data: [] } : await supabase
    .from("settlement_detail_rows")
    .select("*")
    .eq("project_team_id", projectTeamId)
    .order("row_number", { ascending: true });

  const { data: reportRows } = invoiceOnly ? { data: [] } : await supabase
    .from("report_rows")
    .select("*")
    .eq("project_team_id", projectTeamId)
    .order("row_number", { ascending: true });

  const { data: files } = invoiceOnly ? { data: [] } : await supabase
    .from("submission_files")
    .select("*")
    .eq("project_team_id", projectTeamId)
    .order("created_at", { ascending: false });

  const { data: reviewLogs } = await supabase
    .from("review_logs")
    .select("*")
    .eq("project_team_id", projectTeamId)
    .order("created_at", { ascending: false });

  const safeFiles = (files || []) as SubmissionFileRow[];
  const safeSummaryRows = (summaryRows || []) as SettlementSummaryRow[];
  const safeDetailRows = (detailRows || []) as SettlementDetailRow[];
  const safeReportRows = (reportRows || []) as ReportRow[];
  const safeReviewLogs = (reviewLogs || []) as ReviewLogRow[];

  function getReportScreenshots(rowNumber: number | string | null | undefined) {
    const normalizedRowNumber = Number(rowNumber || 0);

    return safeFiles
      .filter((file) => {
        return (
          file.file_category === REPORT_SCREENSHOT_FILE_CATEGORY &&
          getReportScreenshotRowNumber(file.note) === normalizedRowNumber
        );
      })
      .sort(
        (a, b) =>
          getReportScreenshotOrder(a.note) - getReportScreenshotOrder(b.note)
      );
  }
  const invoiceFile = safeFiles.find(
    (file) => file.file_category === "invoice_confirmation"
  );

  if (projectTeamError || !projectTeam) {
    return (
      <main className="min-h-screen bg-slate-950 p-10 text-white">
        <div className="mx-auto max-w-5xl">
          <a
            href="/admin/reviews"
            className="text-sm text-slate-400 hover:text-white"
          >
            ← 返回提交审核
          </a>

          <div className="mt-6 rounded-xl border border-red-500 bg-red-950 p-5">
            <p className="font-bold text-red-300">提交详情读取失败</p>
            <p className="mt-2 text-sm text-red-200">
              {projectTeamError?.message || "数据不存在"}
            </p>
          </div>
        </div>
      </main>
    );
  }

  const invoiceConfirmed = invoiceOnly
    ? hasConfirmedInvoice(safeProjectTeam.status, safeProjectTeam.submitted_at)
    : Boolean(invoiceFile);
  const invoiceUrl = invoiceOnly
    ? getInvoiceUploadUrl(team?.short_name || team?.name)
    : invoiceFile?.file_url;
  const reportSubtotal =
    safeReportRows.reduce((sum, row) => {
      const amount = Number(row?.amount || 0);
      return sum + (Number.isFinite(amount) ? amount : 0);
    }, 0) || 0;
  const reportTaxRate = getTaxRateFromRows(safeDetailRows);
  const reportTax = calculateTaxAmount(reportSubtotal, reportTaxRate);
  const reportTotal =
    getReportTotalAmountFromRows(safeDetailRows) ?? reportSubtotal + reportTax;

  return (
    <main className="min-h-screen bg-slate-950 p-10 text-white">
      <div className="mx-auto max-w-7xl">
        <div className="mb-8">
          <a
            href="/admin/reviews"
            className="text-sm text-slate-400 hover:text-white"
          >
            ← 返回提交审核
          </a>

          <h1 className="mt-4 text-3xl font-bold">提交详情</h1>

          {invoiceOnly ? (
            <p className="mt-4 text-sm text-sky-300">内容激励 · 仅请求书</p>
          ) : isApprovedLike(safeProjectTeam.status) ? (
            <ReportExportButtons
              projectTeamId={projectTeamId}
              folderId={getInvoiceUploadFolderId(team?.short_name || team?.name)}
              config={{
                clientId: process.env.GOOGLE_DRIVE_CLIENT_ID || "",
                apiKey: process.env.GOOGLE_PICKER_API_KEY || "",
                appId: process.env.GOOGLE_CLOUD_PROJECT_NUMBER || "",
              }}
            />
          ) : (
            <p className="mt-4 text-sm text-slate-500">
              审核通过后可导出指定模版 Excel。
            </p>
          )}

          <p className="mt-4 text-slate-400">
            {project?.title || "-"} / {team?.name || "-"}
          </p>

          <div className="mt-6 grid gap-4 md:grid-cols-5">
            <div className="rounded-xl border border-slate-700 bg-slate-900 p-4">
              <p className="text-sm text-slate-500">战队</p>
              <p className="mt-2 font-semibold">{team?.name || "-"}</p>
            </div>

            <div className="rounded-xl border border-slate-700 bg-slate-900 p-4">
              <p className="text-sm text-slate-500">简称</p>
              <p className="mt-2 font-semibold">{team?.short_name || "-"}</p>
            </div>

            <div className="rounded-xl border border-slate-700 bg-slate-900 p-4">
              <p className="text-sm text-slate-500">提交状态</p>
              <p className="mt-2 font-semibold">
                {getAdminStatusLabel(safeProjectTeam.status)}
              </p>
            </div>

            <div className="rounded-xl border border-slate-700 bg-slate-900 p-4">
              <p className="text-sm text-slate-500">提交时间</p>
              <p className="mt-2 font-semibold">
                {safeProjectTeam.submitted_at
                  ? new Date(safeProjectTeam.submitted_at).toLocaleString("ja-JP")
                  : "-"}
              </p>
            </div>

            <div className="rounded-xl border border-slate-700 bg-slate-900 p-4">
              <p className="text-sm text-slate-500">请求书</p>
              <p className="mt-2 font-semibold">
                {invoiceConfirmed ? (invoiceOnly ? "战队已确认上传" : "已上传") : "未确认"}
              </p>
              {invoiceUrl ? (
                <a
                  href={invoiceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-block text-sm text-sky-300 underline"
                >
                  打开文件夹
                </a>
              ) : null}
            </div>
          </div>

          {safeProjectTeam.status === "returned" && safeProjectTeam.return_reason ? (
            <div className="mt-6 rounded-xl border border-yellow-500 bg-yellow-950 p-5 text-yellow-100">
              <p className="font-bold">退回理由</p>
              <p className="mt-2 whitespace-pre-wrap text-sm">
                {safeProjectTeam.return_reason}
              </p>
            </div>
          ) : null}
        </div>

        {(!invoiceOnly || invoiceConfirmed) && <section className="mt-6 rounded-2xl border border-slate-700 bg-slate-900 p-6">
          <h2 className="text-2xl font-bold">审核操作</h2>

          <div className="mt-5 grid gap-6 md:grid-cols-2">
            <form
              action={approveSubmission}
              className="rounded-xl border border-slate-700 bg-slate-950 p-5"
            >
              <input
                type="hidden"
                name="project_team_id"
                value={projectTeamId}
              />

              <p className="text-sm text-slate-400">
                {invoiceOnly ? "请在战队文件夹中核对本项目的请求书。" : "确认资料没有问题后，可以点击审核通过。"}
              </p>

              <button
                type="submit"
                className="mt-4 rounded-xl bg-green-400 px-5 py-3 text-sm font-semibold text-slate-950 hover:bg-green-300"
              >
                审核通过
              </button>
            </form>

            <form
              action={returnSubmission}
              className="rounded-xl border border-slate-700 bg-slate-950 p-5"
            >
              <input
                type="hidden"
                name="project_team_id"
                value={projectTeamId}
              />

              <label className="block text-sm font-medium text-slate-300">
                退回理由
              </label>

              <textarea
                name="return_reason"
                rows={5}
                placeholder={invoiceOnly ? "例：請求書の対象月をご確認のうえ、再提出をお願いいたします。" : "例：截图中无法确认对应选手的出演情况，请补充后再次提交。"}
                className="mt-2 w-full rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-white outline-none focus:border-white"
              />

              <button
                type="submit"
                className="mt-4 rounded-xl bg-yellow-400 px-5 py-3 text-sm font-semibold text-slate-950 hover:bg-yellow-300"
              >
                退回修改
              </button>
            </form>
          </div>
        </section>}

        {!invoiceOnly && <>
        <section className="mt-6 rounded-2xl border border-slate-700 bg-slate-900 p-6">
          <h2 className="text-2xl font-bold">合同/账户信息</h2>

          {!companyInfo ? (
            <p className="mt-4 text-slate-400">暂无提交资料。</p>
          ) : (
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <Info label="合同公司名" value={companyInfo.company_name} />
              <Info label="银行名" value={companyInfo.bank_name} />
              <Info label="口座号码" value={companyInfo.bank_account_number} />
              <Info label="Swift code" value={companyInfo.swift_code} />
            </div>
          )}
        </section>

        <section className="mt-6 rounded-2xl border border-slate-700 bg-slate-900 p-6">
          <h2 className="text-2xl font-bold">验收总表</h2>

          {safeSummaryRows.length === 0 ? (
            <p className="mt-4 text-slate-400">暂无提交资料。</p>
          ) : (
            <div className="mt-4 overflow-hidden rounded-xl border border-slate-700">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-800 text-slate-300">
                  <tr>
                    <th className="px-4 py-3">本次支付内容</th>
                    <th className="px-4 py-3">合同交付日期</th>
                  </tr>
                </thead>

                <tbody>
                  {safeSummaryRows.map((row) => (
                    <tr key={row.id} className="border-t border-slate-700">
                      <td className="px-4 py-3">
                        {row.payment_content || "-"}
                      </td>
                      <td className="px-4 py-3">
                        {row.delivery_due_date || "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="mt-6 rounded-2xl border border-slate-700 bg-slate-900 p-6">
          <h2 className="text-2xl font-bold">结算明细</h2>

          {safeDetailRows.length === 0 ? (
            <p className="mt-4 text-slate-400">暂无提交资料。</p>
          ) : (
            <div className="mt-4 overflow-x-auto rounded-xl border border-slate-700">
              <table className="min-w-[900px] w-full text-left text-sm">
                <thead className="bg-slate-800 text-slate-300">
                  <tr>
                    <th className="px-4 py-3">No.</th>
                    <th className="px-4 py-3">服务/内容项目</th>
                    <th className="px-4 py-3">数量</th>
                    <th className="px-4 py-3">单价</th>
                    <th className="px-4 py-3">小计</th>
                  </tr>
                </thead>

                <tbody>
                  {safeDetailRows.map((row) => (
                    <tr key={row.id} className="border-t border-slate-700">
                      <td className="px-4 py-3 text-slate-400">
                        {row.row_number || "-"}
                      </td>
                      <td className="px-4 py-3">{row.service_item || "-"}</td>
                      <td className="px-4 py-3">{row.quantity || "-"}</td>
                      <td className="px-4 py-3">{row.unit_price || "-"}</td>
                      <td className="px-4 py-3">{formatSubtotal(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="mt-6 rounded-2xl border border-slate-700 bg-slate-900 p-6">
          <h2 className="text-2xl font-bold">结果报告</h2>

          {safeReportRows.length === 0 ? (
            <p className="mt-4 text-slate-400">暂无提交资料。</p>
          ) : (
            <div className="mt-4 overflow-x-auto rounded-xl border border-slate-700">
              <table className="min-w-[1100px] w-full text-left text-sm">
                <thead className="bg-slate-800 text-slate-300">
                  <tr>
                    <th className="px-4 py-3">No.</th>
                    <th className="px-4 py-3">项目内容</th>
                    <th className="px-4 py-3">类型</th>
                    <th className="px-4 py-3">金额</th>
                    <th className="px-4 py-3">链接</th>
                    <th className="px-4 py-3">截图</th>
                    <th className="px-4 py-3">实施日期</th>
                  </tr>
                </thead>

                <tbody>
                  {safeReportRows.map((row) => {
                    const screenshots = getReportScreenshots(row.row_number);

                    return (
                      <tr key={row.id} className="border-t border-slate-700">
                        <td className="px-4 py-3 text-slate-400">
                          {row.row_number || "-"}
                        </td>

                        <td className="px-4 py-3">
                          {row.item_content || "-"}
                        </td>

                        <td className="px-4 py-3">
                          {row.category_type || "-"}
                        </td>

                        <td className="px-4 py-3">{row.amount || "-"}</td>

                        <td className="px-4 py-3">
                          {row.link_url ? (
                            <a
                              href={row.link_url}
                              target="_blank"
                              className="underline"
                            >
                              打开链接
                            </a>
                          ) : (
                            "-"
                          )}
                        </td>

                        <td className="px-4 py-3">
                          {screenshots.length > 0 ? (
                            <div className="flex flex-wrap gap-2">
                              {screenshots.map((screenshot, index) =>
                                screenshot.file_url ? (
                                  <ImagePreview
                                    key={`${screenshot.id}-${index}`}
                                    imageUrl={screenshot.file_url}
                                    fileName={
                                      screenshot.file_name ||
                                      `スクリーンショット ${index + 1}`
                                    }
                                  />
                                ) : null
                              )}
                            </div>
                          ) : (
                            "-"
                          )}
                        </td>

                        <td className="px-4 py-3">
                          {row.implementation_date || "-"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="mt-4 grid gap-3 md:grid-cols-3">
            <AmountInfo label="小计" value={reportSubtotal} />
            <AmountInfo
              label={`消费税（${formatTaxRate(reportTaxRate)}）`}
              value={reportTax}
            />
            <AmountInfo label="合计" value={reportTotal} highlight />
          </div>
        </section>
        </>}

        <section className="mt-6 rounded-2xl border border-slate-700 bg-slate-900 p-6">
          <h2 className="text-2xl font-bold">审核记录</h2>

          {safeReviewLogs.length === 0 ? (
            <p className="mt-4 text-slate-400">暂无审核记录。</p>
          ) : (
            <div className="mt-4 space-y-3">
              {safeReviewLogs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-xl border border-slate-700 bg-slate-950 p-4"
                >
                  <p className="font-semibold">{log.action}</p>

                  <p className="mt-1 text-sm text-slate-400">
                    {log.created_at
                      ? new Date(log.created_at).toLocaleString("ja-JP")
                      : "-"}
                  </p>

                  {log.comment ? (
                    <p className="mt-2 whitespace-pre-wrap text-sm text-slate-300">
                      {log.comment}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

function Info({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="rounded-xl border border-slate-700 bg-slate-950 p-4">
      <p className="text-sm text-slate-500">{label}</p>
      <p className="mt-2 font-semibold">{value || "-"}</p>
    </div>
  );
}

function AmountInfo({
  label,
  value,
  highlight = false,
}: {
  label: string;
  value: number;
  highlight?: boolean;
}) {
  return (
    <div
      className={
        highlight
          ? "rounded-xl border border-green-500 bg-green-950 p-4"
          : "rounded-xl border border-slate-700 bg-slate-950 p-4"
      }
    >
      <p className={highlight ? "text-sm text-green-200" : "text-sm text-slate-500"}>
        {label}
      </p>
      <p className="mt-2 text-xl font-bold">{value.toLocaleString("zh-CN")}</p>
    </div>
  );
}

function formatSubtotal(row: SettlementDetailRow) {
  const storedSubtotal = Number(row?.subtotal);

  if (Number.isFinite(storedSubtotal) && storedSubtotal !== 0) {
    return storedSubtotal;
  }

  const quantity = Number(row?.quantity || 0);
  const unitPrice = Number(row?.unit_price || 0);
  const subtotal = quantity * unitPrice;

  return Number.isFinite(subtotal) ? subtotal : "-";
}

function normalizeRelation<T>(relation: T | T[] | null | undefined) {
  return Array.isArray(relation) ? relation[0] : relation;
}
