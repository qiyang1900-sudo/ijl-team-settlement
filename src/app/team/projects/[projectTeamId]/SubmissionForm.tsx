"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { ProjectSaveResult } from "@/lib/project-submission-save";
import {
  calculateTaxAmount,
  formatTaxRate,
  getReportTotalAmountFromRows,
  getTaxRateFromRows,
  normalizeTaxRate,
} from "@/lib/tax-rate";
import {
  getReportScreenshotOrder,
  getReportScreenshotRowNumber,
  REPORT_SCREENSHOT_FILE_CATEGORY,
} from "@/lib/report-screenshots";
import SubmitButtons from "./SubmitButtons";

type SummaryRow = {
  payment_content: string;
  delivery_due_date: string;
};

type DetailRow = {
  service_item: string;
  quantity: number;
  unit_price: number;
};

type ReportRow = {
  category_type: string;
  link_url: string;
  implementation_date: string;
};

type CompanyInfo = {
  company_name?: string | null;
  bank_name?: string | null;
  bank_account_number?: string | null;
  swift_code?: string | null;
  used_saved_profile?: boolean | null;
};

type ProfileInfo = {
  company_name?: string | null;
  bank_name?: string | null;
  bank_account_number?: string | null;
  swift_code?: string | null;
};

type SourceSummaryRow = Partial<SummaryRow>;
type SourceDetailRow = Partial<DetailRow> & { note?: unknown };
type SourceReportRow = Partial<ReportRow>;

type ScreenshotFile = {
  file_category?: string | null;
  file_name?: string | null;
  note?: string | null;
};

export default function SubmissionForm({
  action,
  projectTeamId,
  teamId,
  currentStatus,
  baseRevision,
  companyInfo,
  profile,
  summaryRows,
  detailRows,
  reportRows,
  screenshotFiles,
  invoiceOnly,
  invoiceUploadUrl,
  invoiceConfirmed,
}: {
  action: (formData: FormData) => Promise<ProjectSaveResult>;
  projectTeamId: string;
  teamId: string;
  currentStatus: string;
  baseRevision: string;
  companyInfo?: CompanyInfo | null;
  profile?: ProfileInfo | null;
  summaryRows: SourceSummaryRow[];
  detailRows: SourceDetailRow[];
  reportRows: SourceReportRow[];
  screenshotFiles: ScreenshotFile[];
  invoiceOnly: boolean;
  invoiceUploadUrl: string;
  invoiceConfirmed: boolean;
}) {
  const router = useRouter();
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const locked = ["submitted", "resubmitted", "reviewing", "approved", "exported"].includes(currentStatus);
  async function save(formData: FormData) {
    if (saving || locked) return;
    setSaving(true);
    setSaveError("");
    try {
      const result = await action(formData);
      if (result.status === "error") { setSaveError(result.message); return; }
      if (result.redirectTo) { router.push(result.redirectTo); router.refresh(); }
    } catch (error) {
      setSaveError(`保存結果を確認できませんでした。入力は保持しています。別のタブで保存状況を確認してください。${error instanceof Error ? error.message : ""}`);
    } finally {
      setSaving(false);
    }
  }
  const defaultCompanyName =
    companyInfo?.company_name || profile?.company_name || "";
  const defaultBankName = companyInfo?.bank_name || profile?.bank_name || "";
  const defaultBankAccountNumber =
    companyInfo?.bank_account_number || profile?.bank_account_number || "";
  const defaultSwiftCode = companyInfo?.swift_code || profile?.swift_code || "";

  const [summaries, setSummaries] = useState<SummaryRow[]>(
    summaryRows && summaryRows.length > 0
      ? summaryRows.slice(0, 3).map((row) => ({
          payment_content: row.payment_content || "",
          delivery_due_date: row.delivery_due_date || "",
        }))
      : [
          {
            payment_content: "",
            delivery_due_date: "",
          },
        ]
  );

  const [details, setDetails] = useState<DetailRow[]>(
    detailRows && detailRows.length > 0
      ? detailRows.slice(0, 7).map((row) => ({
          service_item: row.service_item || "",
          quantity: Number(row.quantity || 1),
          unit_price: Number(row.unit_price || 0),
        }))
      : [
          {
            service_item: "",
            quantity: 1,
            unit_price: 0,
          },
        ]
  );

  const [reports, setReports] = useState<ReportRow[]>(
    reportRows && reportRows.length > 0
      ? reportRows.slice(0, 21).map((row) => ({
          category_type: row.category_type || "",
          link_url: row.link_url || "",
          implementation_date: row.implementation_date || "",
        }))
      : [
          {
            category_type: "",
            link_url: "",
            implementation_date: "",
          },
        ]
  );

  const [fileError, setFileError] = useState("");
  const [taxRate, setTaxRate] = useState(getTaxRateFromRows(detailRows));
  const [reportImageInputCounts, setReportImageInputCounts] = useState<
    Record<number, number>
  >({});

  const totals = useMemo(() => {
    return details.map((row) => {
      const quantity = Number(row.quantity || 0);
      const unitPrice = Number(row.unit_price || 0);
      return quantity * unitPrice;
    });
  }, [details]);
  const subtotalAmount = useMemo(
    () => totals.reduce((sum, amount) => sum + amount, 0),
    [totals]
  );
  const taxAmount = calculateTaxAmount(subtotalAmount, taxRate);
  const totalAmount = subtotalAmount + taxAmount;
  const savedReportTotalAmount = getReportTotalAmountFromRows(detailRows);
  const [manualReportTotalValue, setManualReportTotalValue] = useState<
    string | null
  >(
    savedReportTotalAmount === null ? null : String(savedReportTotalAmount)
  );
  const reportTotalValue = manualReportTotalValue ?? String(totalAmount);

  function getScreenshotsForRow(index: number) {
    const rowNumber = index + 1;

    return (screenshotFiles || [])
      .filter((file) => {
        return (
          file.file_category === REPORT_SCREENSHOT_FILE_CATEGORY &&
          getReportScreenshotRowNumber(file.note) === rowNumber
        );
      })
      .sort(
        (a, b) =>
          getReportScreenshotOrder(a.note) - getReportScreenshotOrder(b.note)
      );
  }

  function updateSummary(index: number, key: keyof SummaryRow, value: string) {
    const nextSummaries = [...summaries];
    nextSummaries[index] = {
      ...nextSummaries[index],
      [key]: value,
    };
    setSummaries(nextSummaries);
  }

  function addSummaryRow() {
    if (summaries.length >= 3) {
      alert("最大3項目まで追加できます。");
      return;
    }

    setSummaries([
      ...summaries,
      {
        payment_content: "",
        delivery_due_date: "",
      },
    ]);
  }

  function removeSummaryRow(index: number) {
    if (summaries.length <= 1) {
      alert("最低1項目は必要です。");
      return;
    }

    if (!window.confirm("この項目を削除しますか？入力中の内容は元に戻せません。")) {
      return;
    }

    setSummaries(summaries.filter((_, i) => i !== index));
  }

  function updateDetail<Key extends keyof DetailRow>(
    index: number,
    key: Key,
    value: DetailRow[Key]
  ) {
    const nextDetails = [...details];
    nextDetails[index] = {
      ...nextDetails[index],
      [key]: value,
    };
    setDetails(nextDetails);

    if (!reports[index]) {
      const nextReports = [...reports];
      nextReports[index] = {
        category_type: "",
        link_url: "",
        implementation_date: "",
      };
      setReports(nextReports);
    }
  }

  function updateReport(index: number, key: keyof ReportRow, value: string) {
    const nextReports = [...reports];
    nextReports[index] = {
      ...nextReports[index],
      [key]: value,
    };
    setReports(nextReports);
  }

  function addRow() {
    if (details.length >= 7) {
      alert("最大7項目まで追加できます。");
      return;
    }

    setDetails([
      ...details,
      {
        service_item: "",
        quantity: 1,
        unit_price: 0,
      },
    ]);

    setReports([
      ...reports,
      {
        category_type: "",
        link_url: "",
        implementation_date: "",
      },
    ]);
  }

  function removeRow(index: number) {
    if (details.length <= 1) {
      alert("最低1項目は必要です。");
      return;
    }

    if (!window.confirm("この項目を削除しますか？関連する結果報告の入力内容も削除されます。")) {
      return;
    }

    setDetails(details.filter((_, i) => i !== index));
    setReports(reports.filter((_, i) => i !== index));
  }

  function getReportImageInputCount(index: number) {
    return reportImageInputCounts[index] || 1;
  }

  function addReportImageInput(index: number) {
    setReportImageInputCounts((current) => ({
      ...current,
      [index]: (current[index] || 1) + 1,
    }));
  }

  function validateReportImages(event: React.ChangeEvent<HTMLInputElement>) {
    setFileError("");

    const files = Array.from(event.target.files || []);

    if (files.length === 0) {
      return;
    }

    for (const file of files) {
      if (!file.type.startsWith("image/")) {
        setFileError(
          "アップロードできるのは画像のみです。PDF / Excel はリンク欄にGoogle Driveリンクをご記入ください。"
        );
        event.target.value = "";
        return;
      }

      if (file.size > 300 * 1024) {
        setFileError(
          "画像は1枚300KB以内にしてください。大きい場合はリンク欄にGoogle Driveリンクをご記入ください。"
        );
        event.target.value = "";
        return;
      }
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        void save(new FormData(event.currentTarget, submitter));
      }}
      encType="multipart/form-data"
      className="space-y-5 text-sm"
    >
      <input type="hidden" name="project_team_id" value={projectTeamId} />
      <input type="hidden" name="team_id" value={teamId} />
      <input type="hidden" name="current_status" value={currentStatus} />
      <input type="hidden" name="base_revision" value={baseRevision} />
      <fieldset disabled={saving || locked} className="contents">
      {!invoiceOnly && <>
      <input type="hidden" name="summary_count" value={summaries.length} />
      <input type="hidden" name="detail_count" value={details.length} />

      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold">① 契約・口座情報</h2>
        <p className="mt-1 text-xs text-slate-500">
          今後も同じ情報を使用する場合は、「次回以降も使用する」を選択してください。
        </p>

        <div className="mt-4 grid gap-3 md:grid-cols-4">
          <Field
            label="契約会社名"
            name="company_name"
            defaultValue={defaultCompanyName}
            placeholder="英語でご入力ください"
            helpText="英語でご入力ください"
          />
          <Field
            label="銀行名"
            name="bank_name"
            defaultValue={defaultBankName}
          />
          <Field
            label="口座番号"
            name="bank_account_number"
            defaultValue={defaultBankAccountNumber}
          />
          <Field
            label="Swift code"
            name="swift_code"
            defaultValue={defaultSwiftCode}
          />
        </div>

        <label className="mt-3 flex items-center gap-2 text-xs text-slate-700">
          <input
            type="checkbox"
            name="save_profile"
            className="h-4 w-4"
            defaultChecked={companyInfo?.used_saved_profile || false}
          />
          この情報を次回以降も使用する
        </label>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold">② 検収総表</h2>

          <button
            type="button"
            onClick={addSummaryRow}
            className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            ＋項目追加
          </button>
        </div>

        <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-[760px] w-full border-collapse text-left text-xs">
            <thead className="bg-slate-100 text-slate-600">
              <tr>
                <th className="w-12 px-3 py-2">No.</th>
                <th className="px-3 py-2">今回の支払内容</th>
                <th className="w-48 px-3 py-2">契約上の納品期日</th>
                <th className="w-20 px-3 py-2">削除</th>
              </tr>
            </thead>

            <tbody>
              {summaries.map((row, index) => (
                <tr key={index} className="border-t border-slate-100">
                  <td className="px-3 py-2 text-slate-500">{index + 1}</td>

                  <td className="px-3 py-2">
                    <input
                      name={`payment_content_${index}`}
                      value={row.payment_content}
                      onChange={(e) =>
                        updateSummary(index, "payment_content", e.target.value)
                      }
                      placeholder="例：2025年秋季リーグ補助金"
                      className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 outline-none focus:border-emerald-500"
                    />
                  </td>

                  <td className="px-3 py-2">
                    <input
                      name={`delivery_due_date_${index}`}
                      value={row.delivery_due_date}
                      onChange={(e) =>
                        updateSummary(index, "delivery_due_date", e.target.value)
                      }
                      placeholder="2025-12-31"
                      className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 outline-none focus:border-emerald-500"
                    />
                  </td>

                  <td className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() => removeSummaryRow(index)}
                      className="rounded-md border border-rose-300 px-2 py-1 text-rose-700 hover:bg-rose-50"
                    >
                      削除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">③ 精算明細</h2>
            <p className="mt-1 text-xs text-slate-500">
              必要に応じて項目を追加してください。小計は自動計算されます。
            </p>
          </div>

          <button
            type="button"
            onClick={addRow}
            className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            ＋項目追加
          </button>
        </div>

        <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-[860px] w-full border-collapse text-left text-xs">
            <thead className="bg-slate-100 text-slate-600">
              <tr>
                <th className="w-12 px-3 py-2">No.</th>
                <th className="px-3 py-2">サービス / 内容項目</th>
                <th className="w-24 px-3 py-2">数量</th>
                <th className="w-32 px-3 py-2">単価</th>
                <th className="w-32 px-3 py-2">小計</th>
                <th className="w-20 px-3 py-2">削除</th>
              </tr>
            </thead>

            <tbody>
              {details.map((row, index) => (
                <tr key={index} className="border-t border-slate-100">
                  <td className="px-3 py-2 text-slate-500">{index + 1}</td>

                  <td className="px-3 py-2">
                    <input
                      name={`service_item_${index}`}
                      value={row.service_item}
                      onChange={(e) =>
                        updateDetail(index, "service_item", e.target.value)
                      }
                      className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 outline-none focus:border-emerald-500"
                    />
                  </td>

                  <td className="px-3 py-2">
                    <input
                      name={`quantity_${index}`}
                      type="number"
                      value={row.quantity}
                      onChange={(e) =>
                        updateDetail(index, "quantity", Number(e.target.value))
                      }
                      className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 outline-none focus:border-emerald-500"
                    />
                  </td>

                  <td className="px-3 py-2">
                    <input
                      name={`unit_price_${index}`}
                      type="number"
                      value={row.unit_price}
                      onChange={(e) =>
                        updateDetail(
                          index,
                          "unit_price",
                          Number(e.target.value)
                        )
                      }
                      className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 outline-none focus:border-emerald-500"
                    />
                  </td>

                  <td className="px-3 py-2">
                    <input
                      name={`subtotal_${index}`}
                      value={totals[index]}
                      readOnly
                      className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-2 text-slate-700"
                    />
                  </td>

                  <td className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() => removeRow(index)}
                      className="rounded-md border border-rose-300 px-2 py-1 text-rose-700 hover:bg-rose-50"
                    >
                      削除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold">④ 結果報告</h2>

        <div className="mt-3 rounded-lg border border-slate-300 bg-white p-3 text-xs text-slate-700">
          ※1項目につき、リンクは1つです。スクリーンショットは必要に応じて「画像を追加」から追加できます。追加しない場合、Excelは従来通りスクリーンショット列1列の形式で出力されます。
        </div>

        <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-[1200px] w-full border-collapse text-left text-xs">
            <thead className="bg-slate-100 text-slate-600">
              <tr>
                <th className="w-12 px-3 py-2">No.</th>
                <th className="px-3 py-2">項目内容</th>
                <th className="w-28 px-3 py-2">種別</th>
                <th className="w-32 px-3 py-2">金額</th>
                <th className="px-3 py-2">リンク</th>
                <th className="w-64 px-3 py-2">スクリーンショット</th>
                <th className="w-36 px-3 py-2">実施日</th>
              </tr>
            </thead>

            <tbody>
              {details.map((detail, index) => {
                const report = reports[index] || {
                  category_type: "",
                  link_url: "",
                  implementation_date: "",
                };

                const uploadedScreenshots = getScreenshotsForRow(index);
                const imageInputCount = getReportImageInputCount(index);

                return (
                  <tr key={index} className="border-t border-slate-100">
                    <td className="px-3 py-2 text-slate-500">{index + 1}</td>

                    <td className="px-3 py-2">
                      <input
                        name={`item_content_${index}`}
                        value={detail.service_item}
                        readOnly
                        className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-2 text-slate-700"
                      />
                    </td>

                    <td className="px-3 py-2">
                      <input
                        name={`category_type_${index}`}
                        value={report.category_type}
                        onChange={(e) =>
                          updateReport(index, "category_type", e.target.value)
                        }
                        className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 outline-none focus:border-emerald-500"
                      />
                    </td>

                    <td className="px-3 py-2">
                      <input
                        name={`report_amount_${index}`}
                        value={totals[index]}
                        readOnly
                        className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-2 text-slate-700"
                      />
                    </td>

                    <td className="px-3 py-2">
                      <input
                        name={`link_url_${index}`}
                        value={report.link_url}
                        onChange={(e) =>
                          updateReport(index, "link_url", e.target.value)
                        }
                        placeholder="出演リンクまたはGoogle Driveリンク"
                        className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 outline-none focus:border-emerald-500"
                      />
                    </td>

                    <td className="px-3 py-2">
                      {uploadedScreenshots.length > 0 ? (
                        <div className="mb-2 rounded-md border border-slate-300 bg-white p-2">
                          <p className="text-[11px] text-slate-500">
                            現在のファイル：
                          </p>
                          <ul className="mt-1 space-y-1 text-[11px] text-slate-700">
                            {uploadedScreenshots.map((file, fileIndex) => (
                              <li key={`${file.note}-${fileIndex}`}>
                                {fileIndex + 1}. {file.file_name || "-"}
                              </li>
                            ))}
                          </ul>

                          <label className="mt-2 flex items-center gap-2 text-[11px] text-rose-700">
                            <input
                              type="checkbox"
                              name={`delete_screenshot_${index}`}
                              value="true"
                              onChange={(event) => {
                                if (
                                  event.target.checked &&
                                  !window.confirm(
                                    "この項目の画像をすべて削除しますか？保存後、現在の画像は削除されます。"
                                  )
                                ) {
                                  event.target.checked = false;
                                }
                              }}
                              className="h-3 w-3"
                            />
                            この項目の画像をすべて削除する
                          </label>
                        </div>
                      ) : null}

                      <div className="space-y-2">
                        {Array.from({ length: imageInputCount }).map(
                          (_, imageInputIndex) => (
                            <label
                              key={`${index}-${imageInputIndex}`}
                              className="block rounded-md border border-slate-200 bg-slate-50 p-2"
                            >
                              <span className="mb-1 block text-[11px] font-semibold text-slate-600">
                                追加画像 {imageInputIndex + 1}
                              </span>
                              <input
                                type="file"
                                name={`report_screenshot_${index}`}
                                accept="image/*"
                                onChange={validateReportImages}
                                className="w-full rounded-md border border-slate-300 bg-white px-2 py-2"
                              />
                            </label>
                          )
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => addReportImageInput(index)}
                        className="mt-2 rounded-md border border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        ＋画像を追加
                      </button>

                      <p className="mt-1 text-[11px] text-slate-500">
                        新しく選択した画像は、現在の画像の後ろに追加されます。現在の画像を消す場合のみ「この項目の画像をすべて削除する」を選択してください。
                      </p>
                    </td>

                    <td className="px-3 py-2">
                      <input
                        name={`implementation_date_${index}`}
                        value={report.implementation_date}
                        onChange={(e) =>
                          updateReport(
                            index,
                            "implementation_date",
                            e.target.value
                          )
                        }
                        placeholder="2025-12-31"
                        className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 outline-none focus:border-emerald-500"
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <AmountCard label="小計" value={subtotalAmount} />
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
            <label className="block text-xs text-slate-500">
              消費税（{formatTaxRate(taxRate)}）
            </label>
            <select
              name="tax_rate"
              value={String(taxRate)}
              onChange={(event) =>
                setTaxRate(normalizeTaxRate(event.target.value))
              }
              className="mt-2 w-full rounded-md border border-slate-300 bg-white px-2 py-2 text-sm text-slate-950 outline-none focus:border-emerald-500"
            >
              <option value="0">0%</option>
              <option value="0.1">10%</option>
            </select>
            <p className="mt-2 text-xl font-bold">
              {taxAmount.toLocaleString("ja-JP")}
            </p>
          </div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4">
            <label className="block text-xs text-emerald-700">
              合計（手動調整可）
            </label>
            <input
              name="report_total_amount"
              type="number"
              step="1"
              value={reportTotalValue}
              onChange={(event) => {
                setManualReportTotalValue(event.target.value);
              }}
              className="mt-2 w-full rounded-md border border-emerald-300 bg-white px-2 py-2 text-xl font-bold text-slate-950 outline-none focus:border-emerald-600"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-700">
              <span>
                自動計算：
                {totalAmount.toLocaleString("ja-JP")}
              </span>
              {manualReportTotalValue !== null ? (
                <button
                  type="button"
                  onClick={() => {
                    setManualReportTotalValue(null);
                  }}
                  className="font-semibold underline"
                >
                  自動計算に戻す
                </button>
              ) : null}
            </div>
          </div>
        </div>

        {fileError ? (
          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
            {fileError}
          </div>
        ) : null}
      </section>

      </>}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold">{invoiceOnly ? "請求書" : "⑤ 請求書"}</h2>
        {!locked && <p className="mt-1 text-xs text-slate-500">
          請求書は指定フォルダへアップロードし、完了後にチェックしてください。
        </p>}

        {invoiceUploadUrl ? (
          <div className="mt-4 flex flex-col gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 md:flex-row md:items-center md:justify-between">
            <a
              href={invoiceUploadUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex w-fit rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              請求書アップロードフォルダを開く
            </a>

            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <input
                type="checkbox"
                name="invoice_uploaded"
                required={invoiceOnly}
                className="h-4 w-4"
                defaultChecked={invoiceConfirmed}
              />
              請求書をアップロードしました
            </label>
          </div>
        ) : (
          <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            請求書アップロード先が設定されていません。管理者にご連絡ください。
          </div>
        )}
      </section>

      {saveError ? <p role="alert" className="rounded-md border border-rose-300 bg-rose-50 p-3 text-rose-800">{saveError}</p> : null}
      {!locked && (!invoiceOnly || invoiceUploadUrl) ? <SubmitButtons saving={saving} invoiceOnly={invoiceOnly} /> : null}
      </fieldset>
    </form>
  );
}

function Field({
  label,
  name,
  defaultValue,
  placeholder,
  helpText,
  type = "text",
}: {
  label: string;
  name: string;
  defaultValue?: string;
  placeholder?: string;
  helpText?: string;
  type?: string;
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-slate-700">{label}</label>
      <input
        name={name}
        type={type}
        defaultValue={defaultValue}
        placeholder={placeholder}
        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-2 text-sm text-slate-950 outline-none focus:border-emerald-500"
      />
      {helpText ? (
        <p className="mt-1 text-[11px] text-slate-500">{helpText}</p>
      ) : null}
    </div>
  );
}

function AmountCard({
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
          ? "rounded-lg border border-emerald-200 bg-emerald-50 p-4"
          : "rounded-lg border border-slate-200 bg-slate-50 p-4"
      }
    >
      <p className={highlight ? "text-xs text-emerald-700" : "text-xs text-slate-500"}>
        {label}
      </p>
      <p className="mt-1 text-xl font-bold">
        {value.toLocaleString("ja-JP")}
      </p>
    </div>
  );
}
