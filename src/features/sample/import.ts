import { parse } from "csv-parse/browser/esm/sync";

// SampleへのCSV一括追加について、画面側の「ファイルの事前確認」「応答の分類」「送信の流れ」を扱う。
// DOM・Bootstrap・Supabase SDKに依存しないため、通信を置き換えた単体テストで確認できる。
// 見出し・上限・関数名・表示文言は、認証後のSSR HTMLから受け取る（このファイルに業務文言を持たない）。
// 注意：見出し・件数上限・サイズ上限のルールは、関数側 supabase/functions/sample-import/csv-validation.ts と
// body-reader.ts にも同じ内容がある。関数が独立に全件を検証するため、画面側は「明らかな不備を送らない」ための事前確認に留める。

export type ImportConfig = {
  // CSV 1行目に必須の見出し。
  header: string;
  // ファイル全体の最大バイト数（この値ちょうどは許容）。
  maxBytes: number;
  // 見出しを除くデータの最大件数（この値ちょうどは許容）。
  maxRecords: number;
};

// 選んだファイルのうち、このモジュールが使う部分だけを表す型（Fileと同じ形）。
export type ImportFile = {
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
};

export type FileSelection =
  // ファイルが選ばれていない。
  | { kind: "empty" }
  // ファイルが大きすぎる（読み込まず、通信もしない）。
  | { kind: "too-large" }
  // CSVとして読めない、見出しの相違、データ0件または上限超過など。通信しない。
  | { kind: "invalid-file" }
  // 送信できる。recordCountは見出しを除くデータ件数。
  | { kind: "ready"; recordCount: number };

// 関数呼び出しの結果。HTTP応答を受け取れた場合と、受け取れなかった場合（通信途絶など）を区別する。
export type FunctionCallResult =
  | { kind: "response"; status: number; body: unknown }
  | { kind: "no-response" };

export type ImportOutcome =
  // 送信対象がない、または送信中のため、何もしなかった。
  | { kind: "ignored" }
  // 全件を追加できた。listOutcomeは一覧の再取得結果。
  | { kind: "success"; insertedCount: number; listOutcome: string }
  // ファイル全体の形式不備（関数の判定）。
  | { kind: "invalid-file" }
  // ファイルが大きすぎる（関数の判定）。
  | { kind: "too-large" }
  // 行の不備。番号は見出しを除くデータの番号。
  | { kind: "invalid-records"; recordNumbers: number[] }
  // ログイン切れ。
  | { kind: "unauthenticated" }
  // 権限なし（利用停止中など）。
  | { kind: "forbidden" }
  // 1件も追加されていないと確定している失敗。
  | { kind: "not-saved" }
  // 追加されたか確認できない（通信途絶・不整合など）。自動で再送しない。
  | { kind: "unknown" };

export type ImportDependencies = {
  // 元のCSVバイト列を関数へ1回送る。
  invoke(bytes: ArrayBuffer): Promise<FunctionCallResult>;
  // 追加成功後に一覧を再取得する。
  reloadList(): Promise<string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// 画面でCSVを事前確認する。例外にCSVの本文が含まれ得るため、内容は保持・出力しない。
export function inspectCsv(
  bytes: Uint8Array,
  config: ImportConfig,
): { kind: "ready"; recordCount: number } | { kind: "invalid-file" } {
  let text: string;
  try {
    // fatal: UTF-8として不正なバイト列は例外にする。BOMは取り除かれる。
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { kind: "invalid-file" };
  }

  let rows: string[][];
  try {
    // 関数側と同じ解析条件。空行を読み飛ばさず、列数の相違でも例外にしない。
    rows = parse(text, {
      bom: true,
      relax_column_count: true,
      skip_empty_lines: false,
    }) as string[][];
  } catch {
    return { kind: "invalid-file" };
  }

  const header = rows[0];
  if (header === undefined || header.length !== 1 || header[0] !== config.header) {
    return { kind: "invalid-file" };
  }

  const recordCount = rows.length - 1;
  if (recordCount < 1 || recordCount > config.maxRecords) {
    return { kind: "invalid-file" };
  }

  return { kind: "ready", recordCount };
}

// 関数の応答を、画面が表示を切り替える結果へ分類する。
// 追加されなかったと確定できる場合だけ「失敗」とし、それ以外は成否不明にする。
export function classifyImportResponse(
  result: FunctionCallResult,
  expectedCount: number,
  config: ImportConfig,
): Exclude<ImportOutcome, { kind: "ignored" } | { kind: "success" }> | { kind: "inserted"; insertedCount: number } {
  if (result.kind === "no-response") {
    return { kind: "unknown" };
  }

  const { status, body } = result;
  const errorCode = isRecord(body) && typeof body.error === "string" ? body.error : undefined;

  if (status === 200) {
    // 成功件数は、送信した件数と一致する場合だけ確定する。
    if (
      isRecord(body) &&
      Number.isInteger(body.insertedCount) &&
      body.insertedCount === expectedCount
    ) {
      return { kind: "inserted", insertedCount: expectedCount };
    }
    return { kind: "unknown" };
  }

  if (status === 400 && errorCode === "invalid-file") {
    return { kind: "invalid-file" };
  }

  if (status === 400 && errorCode === "invalid-records" && isRecord(body)) {
    const numbers = body.recordNumbers;
    if (
      Array.isArray(numbers) &&
      numbers.length > 0 &&
      numbers.every(
        (number) => Number.isInteger(number) && number >= 1 && number <= config.maxRecords,
      )
    ) {
      return { kind: "invalid-records", recordNumbers: numbers as number[] };
    }
    return { kind: "unknown" };
  }

  if (status === 413 && errorCode === "too-large") {
    return { kind: "too-large" };
  }

  if (status === 401) {
    return { kind: "unauthenticated" };
  }

  if (status === 403 && errorCode === "forbidden") {
    return { kind: "forbidden" };
  }

  if (
    (status === 500 && errorCode === "save-failed") ||
    (status === 503 && errorCode === "service-unavailable")
  ) {
    return { kind: "not-saved" };
  }

  // 502・想定外のステータス・想定外の本文は、追加されなかったと断定できない。
  return { kind: "unknown" };
}

// 選んだCSVの保持と、送信（関数呼び出しは1回だけ）の流れを管理する。
export function createImportFlow(config: ImportConfig, deps: ImportDependencies) {
  let selectedBytes: ArrayBuffer | null = null;
  let selectedCount = 0;
  let isSending = false;
  let selectionGeneration = 0;

  function clear() {
    selectionGeneration += 1;
    selectedBytes = null;
    selectedCount = 0;
  }

  // ファイルを選んだときに呼ぶ。選び直し・取消の途中で古い読み込みが結果を上書きしない。
  async function select(file: ImportFile | null): Promise<FileSelection> {
    clear();
    const generation = selectionGeneration;

    if (file === null) {
      return { kind: "empty" };
    }

    if (file.size > config.maxBytes) {
      return { kind: "too-large" };
    }

    let bytes: ArrayBuffer;
    try {
      bytes = await file.arrayBuffer();
    } catch {
      return { kind: "invalid-file" };
    }

    if (generation !== selectionGeneration) {
      return { kind: "empty" };
    }

    // 読み込み後の実サイズでも上限を確認する。
    if (bytes.byteLength > config.maxBytes) {
      return { kind: "too-large" };
    }

    const inspected = inspectCsv(new Uint8Array(bytes), config);
    if (inspected.kind === "invalid-file") {
      return inspected;
    }

    selectedBytes = bytes;
    selectedCount = inspected.recordCount;
    return { kind: "ready", recordCount: inspected.recordCount };
  }

  // 選んだCSVを関数へ1回送る。送信中の再呼び出しや、選択がない場合は何もしない。
  async function send(): Promise<ImportOutcome> {
    if (isSending || selectedBytes === null) {
      return { kind: "ignored" };
    }

    const bytes = selectedBytes;
    const expectedCount = selectedCount;
    isSending = true;

    let result: FunctionCallResult;
    try {
      result = await deps.invoke(bytes);
    } catch {
      result = { kind: "no-response" };
    } finally {
      isSending = false;
    }

    const outcome = classifyImportResponse(result, expectedCount, config);

    if (outcome.kind === "inserted") {
      // 追加済みのCSVを残さない。一覧の更新失敗でも、同じCSVを再送させない。
      clear();
      let listOutcome: string;
      try {
        listOutcome = await deps.reloadList();
      } catch {
        listOutcome = "error";
      }
      return { kind: "success", insertedCount: outcome.insertedCount, listOutcome };
    }

    // ログイン切れ・成否不明では、選んだCSVを消し、同じCSVを黙って再送できないようにする。
    if (outcome.kind === "unauthenticated" || outcome.kind === "unknown") {
      clear();
    }

    return outcome;
  }

  return {
    select,
    send,
    clear,
    get recordCount() {
      return selectedCount;
    },
    get hasSelection() {
      return selectedBytes !== null;
    },
    get sending() {
      return isSending;
    },
  };
}
