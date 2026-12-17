import type { DesignatedVideo } from "@/lib/incentive-score";

export type VideoRow = DesignatedVideo & { code: string; name: string; status: string };

export async function videoWorkbook(month: string, rows: VideoRow[]) {
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(month, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = [
    { header: "対象月", key: "month", width: 13 }, { header: "略称", key: "code", width: 12 },
    { header: "チーム名", key: "name", width: 26 }, { header: "投稿者", key: "account", width: 24 },
    { header: "種別", key: "kind", width: 14 }, { header: "投稿日", key: "date", width: 16 },
    { header: "動画内容", key: "title", width: 49 }, { header: "動画リンク", key: "link", width: 64 },
    { header: "確認メモ", key: "memo", width: 36 },
  ];
  sheet.getRow(1).eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3951" } };
  });
  sheet.getRow(1).height = 24;
  // Explicit public-facing fields only. ExcelJS writes strings as text, not formulas.
  for (const video of rows) {
    const row = sheet.addRow({
      month, code: video.code, name: video.name, account: video.account,
      kind: video.kind === "长视频" ? "横動画" : video.kind === "Shorts" ? "Shorts" : "その他",
      date: video.publishedOn, title: video.title,
      link: video.url ? { text: video.url, hyperlink: video.url } : "",
    });
    row.getCell("title").alignment = { wrapText: true };
    if (video.url) row.getCell("link").font = { underline: true, color: { argb: "FF0369A1" } };
  }
  sheet.autoFilter = "A1:I" + sheet.rowCount;
  return book.xlsx.writeBuffer();
}
