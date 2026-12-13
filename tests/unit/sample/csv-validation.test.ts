import { describe, expect, it } from "vitest";

import {
  CSV_MAX_DATA_RECORDS,
  validateCsvBytes,
} from "../../../supabase/functions/sample-import/csv-validation.ts";

const encoder = new TextEncoder();

function csvBytes(text: string): Uint8Array {
  return encoder.encode(text);
}

// 見出し「内容」の後に、データ行を並べたCSV文字列を作る。
function csvOf(rows: string[], lineEnd = "\n"): string {
  return ["内容", ...rows].join(lineEnd) + lineEnd;
}

describe("validateCsvBytes: 正常", () => {
  it("2件を保存対象として返し、前後の空白を除く", () => {
    const result = validateCsvBytes(
      csvBytes(csvOf(["見積書を作成する", "  会議室を予約する  "])),
    );
    expect(result).toEqual({
      kind: "valid",
      contents: ["見積書を作成する", "会議室を予約する"],
    });
  });

  it("引用符内の改行を含む1件は、物理行が複数でも1件として数える", () => {
    const result = validateCsvBytes(
      csvBytes('内容\n"A社に連絡する\n明日までに回答"\n請求書を確認する\n'),
    );
    expect(result).toEqual({
      kind: "valid",
      contents: ["A社に連絡する\n明日までに回答", "請求書を確認する"],
    });
  });

  it("引用符内のカンマと二重引用符のエスケープを内容として扱う", () => {
    const result = validateCsvBytes(csvBytes('内容\n"りんご,みかん"\n"彼は""はい""と言った"\n'));
    expect(result).toEqual({
      kind: "valid",
      contents: ["りんご,みかん", '彼は"はい"と言った'],
    });
  });

  it("CRLFでも同じ結果になる", () => {
    const result = validateCsvBytes(csvBytes(csvOf(["a", "b"], "\r\n")));
    expect(result).toEqual({ kind: "valid", contents: ["a", "b"] });
  });

  it("UTF-8のBOM付きでも見出しを認識する", () => {
    const body = csvBytes(csvOf(["a"]));
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...body]);
    expect(validateCsvBytes(withBom)).toEqual({ kind: "valid", contents: ["a"] });
  });

  it("末尾に改行がなくても、末尾の通常の改行があっても同じ件数になる", () => {
    expect(validateCsvBytes(csvBytes("内容\na"))).toEqual({
      kind: "valid",
      contents: ["a"],
    });
    expect(validateCsvBytes(csvBytes("内容\na\n"))).toEqual({
      kind: "valid",
      contents: ["a"],
    });
    expect(validateCsvBytes(csvBytes("内容\r\na\r\n"))).toEqual({
      kind: "valid",
      contents: ["a"],
    });
  });

  it("同じ内容の行が複数あっても重複を理由に拒否しない", () => {
    expect(validateCsvBytes(csvBytes(csvOf(["同じ", "同じ"])))).toEqual({
      kind: "valid",
      contents: ["同じ", "同じ"],
    });
  });

  it("全角スペースやタブも前後から除く", () => {
    expect(validateCsvBytes(csvBytes(csvOf(["　内容\t"])))).toEqual({
      kind: "valid",
      contents: ["内容"],
    });
  });
});

describe("validateCsvBytes: 件数・文字数の境界", () => {
  it("データ100件は許容する", () => {
    const rows = Array.from({ length: CSV_MAX_DATA_RECORDS }, (_, i) => `行${i + 1}`);
    const result = validateCsvBytes(csvBytes(csvOf(rows)));
    expect(result.kind).toBe("valid");
    if (result.kind === "valid") {
      expect(result.contents).toHaveLength(100);
    }
  });

  it("データ101件はファイル単位の不備にする", () => {
    const rows = Array.from({ length: CSV_MAX_DATA_RECORDS + 1 }, (_, i) => `行${i + 1}`);
    expect(validateCsvBytes(csvBytes(csvOf(rows)))).toEqual({ kind: "invalid-file" });
  });

  it("内容200文字は許容し、201文字は行の不備にする", () => {
    expect(validateCsvBytes(csvBytes(csvOf(["あ".repeat(200)])))).toEqual({
      kind: "valid",
      contents: ["あ".repeat(200)],
    });
    expect(validateCsvBytes(csvBytes(csvOf(["あ".repeat(201)])))).toEqual({
      kind: "invalid-records",
      recordNumbers: [1],
    });
  });

  it("文字数はUTF-16ではなくUnicodeコードポイントで数える", () => {
    // 絵文字は1文字（UTF-16では2要素）。200個なら許容、201個なら不備。
    expect(validateCsvBytes(csvBytes(csvOf(["😀".repeat(200)]))).kind).toBe("valid");
    expect(validateCsvBytes(csvBytes(csvOf(["😀".repeat(201)])))).toEqual({
      kind: "invalid-records",
      recordNumbers: [1],
    });
  });

  it("前後の空白は文字数に含めない", () => {
    const padded = ` ${"あ".repeat(200)} `;
    expect(validateCsvBytes(csvBytes(csvOf([padded]))).kind).toBe("valid");
  });
});

describe("validateCsvBytes: 行の不備（番号付き）", () => {
  it("途中の空行を、空のデータ行としてその番号で不正にする", () => {
    expect(validateCsvBytes(csvBytes("内容\n議事録を送る\n\n請求書を確認する\n"))).toEqual({
      kind: "invalid-records",
      recordNumbers: [2],
    });
  });

  it("末尾に空行が続く場合は、その空行を番号付きで不正にする", () => {
    expect(validateCsvBytes(csvBytes("内容\na\n\n"))).toEqual({
      kind: "invalid-records",
      recordNumbers: [2],
    });
    expect(validateCsvBytes(csvBytes("内容\na\n\n\n"))).toEqual({
      kind: "invalid-records",
      recordNumbers: [2, 3],
    });
  });

  it("空白だけの行を不正にする", () => {
    expect(validateCsvBytes(csvBytes('内容\n"   "\n　\n'))).toEqual({
      kind: "invalid-records",
      recordNumbers: [1, 2],
    });
  });

  it("不備の番号をすべて昇順で返す", () => {
    const rows = ["", "正常", "あ".repeat(201), "正常"];
    expect(validateCsvBytes(csvBytes(csvOf(rows)))).toEqual({
      kind: "invalid-records",
      recordNumbers: [1, 3],
    });
  });

  it("最終行だけが不正でも、保存対象を返さない", () => {
    const result = validateCsvBytes(
      csvBytes(csvOf(["a", "b", "c", "d", "あ".repeat(201)])),
    );
    expect(result).toEqual({ kind: "invalid-records", recordNumbers: [5] });
    expect("contents" in result).toBe(false);
  });

  it("列が2つある行を、その番号で不正にする", () => {
    expect(validateCsvBytes(csvBytes("内容\n正常\n左,右\n正常\n"))).toEqual({
      kind: "invalid-records",
      recordNumbers: [2],
    });
  });
});

describe("validateCsvBytes: ファイル単位の不備", () => {
  it("空のバイト列", () => {
    expect(validateCsvBytes(new Uint8Array(0))).toEqual({ kind: "invalid-file" });
  });

  it("見出しだけでデータ0件", () => {
    expect(validateCsvBytes(csvBytes("内容\n"))).toEqual({ kind: "invalid-file" });
    expect(validateCsvBytes(csvBytes("内容"))).toEqual({ kind: "invalid-file" });
  });

  it("見出しが「内容」ではない", () => {
    expect(validateCsvBytes(csvBytes("本文\na\n"))).toEqual({ kind: "invalid-file" });
    expect(validateCsvBytes(csvBytes("a\n"))).toEqual({ kind: "invalid-file" });
  });

  it("見出しが2列", () => {
    expect(validateCsvBytes(csvBytes("内容,備考\na,b\n"))).toEqual({ kind: "invalid-file" });
  });

  it("引用符が閉じていない", () => {
    expect(validateCsvBytes(csvBytes('内容\n"abc\n'))).toEqual({ kind: "invalid-file" });
  });

  it("引用符のないセル内に引用符がある", () => {
    expect(validateCsvBytes(csvBytes('内容\nab"c\n'))).toEqual({ kind: "invalid-file" });
  });

  it("UTF-8として不正なバイト列", () => {
    const body = new Uint8Array([...csvBytes("内容\n"), 0xff, 0xfe, 0x0a]);
    expect(validateCsvBytes(body)).toEqual({ kind: "invalid-file" });
  });

  it("ファイル単位の不備を、行の不備より先に返す", () => {
    // 101件のうち1件目が空でも、行番号ではなくファイル単位の不備にする。
    const rows = ["", ...Array.from({ length: CSV_MAX_DATA_RECORDS }, () => "a")];
    expect(validateCsvBytes(csvBytes(csvOf(rows)))).toEqual({ kind: "invalid-file" });
  });
});
