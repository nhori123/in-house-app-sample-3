import { parse } from "csv-parse/sync";

// Sampleへ一括追加するCSVの、全行検証。入出力だけで完結し、通信・ログ出力・DB操作をしない。
// 受け取るのは「元のCSVバイト列」。全件が正常な場合だけ保存対象を返し、1件でも不備があれば返さない。

// 見出しを除いたデータ行の最大件数。
export const CSV_MAX_DATA_RECORDS = 100;

// CSVの1行目に必須の見出し（Sampleの「内容」列）。
export const CSV_HEADER = "内容";

// 前後空白を除いた内容の最大文字数（Unicodeコードポイント数）。
// 画面側のルール（src/features/sample/logic.ts）と同じ。関数フォルダー外のファイルは
// 配備時に取り込めるか未確認のため、ここに同じルールを書いている。変更時は両方を直す。
const CONTENT_MAX_CODE_POINTS = 200;

export type CsvValidationResult =
  // 全件が正常。前後空白を除いた保存対象の内容を、CSVの順に返す。
  | { kind: "valid"; contents: string[] }
  // ファイル全体の形式の不備。引用符の閉じ忘れ、見出しの相違、UTF-8不正、0件、101件以上など。
  | { kind: "invalid-file" }
  // 特定できた行の不備。番号は見出しを除いたデータの番号（1件目が1）。昇順で全件を返す。
  | { kind: "invalid-records"; recordNumbers: number[] };

// 前後空白を除いた内容が、保存できる1〜200文字か判定する。
function normalizeContent(value: string): { content: string; isValid: boolean } {
  const content = value.trim();
  const length = Array.from(content).length;
  return {
    content,
    isValid: length >= 1 && length <= CONTENT_MAX_CODE_POINTS,
  };
}

// CSVのバイト列を検証する。ファイル全体の形式の不備を、行ごとの不備より先に返す。
export function validateCsvBytes(bytes: Uint8Array): CsvValidationResult {
  let text: string;
  try {
    // fatal: UTF-8として不正なバイト列は例外にする。BOMは取り除かれる。
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { kind: "invalid-file" };
  }

  let rows: string[][];
  try {
    // skip_empty_lines: false … 空行を読み飛ばさず、空のデータ行として不正にする。
    // relax_column_count: true … 列数の相違で例外にせず、行ごとに番号付きで不正にする。
    rows = parse(text, {
      bom: true,
      relax_column_count: true,
      skip_empty_lines: false,
    }) as string[][];
  } catch {
    // 例外にCSVの本文が含まれ得るため、内容は保持・出力しない。
    return { kind: "invalid-file" };
  }

  const header = rows[0];
  if (header === undefined || header.length !== 1 || header[0] !== CSV_HEADER) {
    return { kind: "invalid-file" };
  }

  const dataRows = rows.slice(1);
  if (dataRows.length < 1 || dataRows.length > CSV_MAX_DATA_RECORDS) {
    return { kind: "invalid-file" };
  }

  const contents: string[] = [];
  const recordNumbers: number[] = [];
  dataRows.forEach((row, index) => {
    const recordNumber = index + 1;
    const cell = row.length === 1 ? row[0] : undefined;
    if (cell === undefined) {
      recordNumbers.push(recordNumber);
      return;
    }
    const { content, isValid } = normalizeContent(cell);
    if (!isValid) {
      recordNumbers.push(recordNumber);
      return;
    }
    contents.push(content);
  });

  if (recordNumbers.length > 0) {
    return { kind: "invalid-records", recordNumbers };
  }
  return { kind: "valid", contents };
}
