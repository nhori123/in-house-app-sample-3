import { describe, expect, it } from "vitest";

import {
  classifyImportResponse,
  createImportFlow,
  inspectCsv,
} from "../../../src/features/sample/import.ts";
import type {
  FunctionCallResult,
  ImportConfig,
  ImportFile,
} from "../../../src/features/sample/import.ts";
import { validateCsvBytes } from "../../../supabase/functions/sample-import/csv-validation.ts";

// すべて架空の値。実際のCSV・URL・トークンは使わない。
const CONFIG: ImportConfig = { header: "内容", maxBytes: 102_400, maxRecords: 100 };
const encoder = new TextEncoder();

function bytesOf(text: string): Uint8Array {
  return encoder.encode(text);
}

function fileOf(text: string): ImportFile & { reads: number } {
  const bytes = bytesOf(text);
  const file = {
    size: bytes.byteLength,
    reads: 0,
    arrayBuffer() {
      file.reads += 1;
      return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    },
  };
  return file;
}

const TWO_RECORDS = '内容\n"1行目\n続き"\n2件目\n';

describe("inspectCsv: 画面での事前確認", () => {
  it("見出しを除くデータ件数を返す（セル内改行を含む2件は2件）", () => {
    expect(inspectCsv(bytesOf(TWO_RECORDS), CONFIG)).toEqual({ kind: "ready", recordCount: 2 });
  });

  it("BOM付き・CRLFでも同じ件数になる", () => {
    const body = bytesOf("内容\r\na\r\nb\r\n");
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...body]);
    expect(inspectCsv(withBom, CONFIG)).toEqual({ kind: "ready", recordCount: 2 });
  });

  it("100件は許容し、101件・0件・見出し違い・UTF-8不正・引用符不整合は形式不正", () => {
    const rows = (n: number) => ["内容", ...Array.from({ length: n }, (_, i) => `行${i}`)].join("\n");
    expect(inspectCsv(bytesOf(rows(100)), CONFIG)).toEqual({ kind: "ready", recordCount: 100 });
    expect(inspectCsv(bytesOf(rows(101)), CONFIG)).toEqual({ kind: "invalid-file" });
    expect(inspectCsv(bytesOf("内容\n"), CONFIG)).toEqual({ kind: "invalid-file" });
    expect(inspectCsv(bytesOf("本文\na\n"), CONFIG)).toEqual({ kind: "invalid-file" });
    expect(inspectCsv(bytesOf("内容,備考\na,b\n"), CONFIG)).toEqual({ kind: "invalid-file" });
    expect(inspectCsv(new Uint8Array([...bytesOf("内容\n"), 0xff, 0x0a]), CONFIG)).toEqual({
      kind: "invalid-file",
    });
    expect(inspectCsv(bytesOf('内容\n"abc\n'), CONFIG)).toEqual({ kind: "invalid-file" });
  });

  it("行の不備（空行・200文字超など）は画面では判定せず、送信できる（関数が判定する）", () => {
    expect(inspectCsv(bytesOf(`内容\n\n${"あ".repeat(201)}\n`), CONFIG)).toEqual({
      kind: "ready",
      recordCount: 2,
    });
  });
});

describe("画面の事前確認と関数の検証：ファイル単位の判定が一致する", () => {
  const cases: Array<[string, Uint8Array]> = [
    ["正常（セル内改行を含む2件）", bytesOf(TWO_RECORDS)],
    ["BOM付き", new Uint8Array([0xef, 0xbb, 0xbf, ...bytesOf("内容\na\n")])],
    ["末尾に改行なし", bytesOf("内容\na")],
    ["末尾に空行", bytesOf("内容\na\n\n")],
    ["途中の空行", bytesOf("内容\na\n\nb\n")],
    ["見出しだけ", bytesOf("内容\n")],
    ["空", new Uint8Array(0)],
    ["見出し違い", bytesOf("本文\na\n")],
    ["2列の見出し", bytesOf("内容,備考\na,b\n")],
    ["2列のデータ行", bytesOf("内容\na,b\n")],
    ["引用符の閉じ忘れ", bytesOf('内容\n"abc\n')],
    ["引用符のないセル内の引用符", bytesOf('内容\nab"c\n')],
    ["UTF-8不正", new Uint8Array([...bytesOf("内容\n"), 0xff, 0xfe, 0x0a])],
    ["101件", bytesOf(["内容", ...Array.from({ length: 101 }, () => "a")].join("\n"))],
    ["200文字超の行", bytesOf(`内容\n${"あ".repeat(201)}\n`)],
  ];

  it.each(cases)("%s", (_name, bytes) => {
    const screen = inspectCsv(bytes, CONFIG);
    const fn = validateCsvBytes(bytes);

    if (fn.kind === "invalid-file") {
      expect(screen).toEqual({ kind: "invalid-file" });
    } else {
      expect(screen.kind).toBe("ready");
    }
    if (fn.kind === "valid" && screen.kind === "ready") {
      expect(screen.recordCount).toBe(fn.contents.length);
    }
  });
});

describe("classifyImportResponse: 応答の分類", () => {
  const response = (status: number, body: unknown): FunctionCallResult => ({
    kind: "response",
    status,
    body,
  });

  it("200で件数が送信件数と一致すれば成功", () => {
    expect(classifyImportResponse(response(200, { insertedCount: 2 }), 2, CONFIG)).toEqual({
      kind: "inserted",
      insertedCount: 2,
    });
  });

  it.each([
    ["件数が少ない", { insertedCount: 1 }],
    ["件数が多い", { insertedCount: 3 }],
    ["件数が文字列", { insertedCount: "2" }],
    ["件数なし", {}],
    ["本文なし", undefined],
    ["配列", [2]],
  ])("200でも %s は成否不明", (_name, body) => {
    expect(classifyImportResponse(response(200, body), 2, CONFIG)).toEqual({ kind: "unknown" });
  });

  it("入力不正（400）を、形式不正と行番号付きに分ける", () => {
    expect(classifyImportResponse(response(400, { error: "invalid-file" }), 2, CONFIG)).toEqual({
      kind: "invalid-file",
    });
    expect(
      classifyImportResponse(
        response(400, { error: "invalid-records", recordNumbers: [2, 5] }),
        9,
        CONFIG,
      ),
    ).toEqual({ kind: "invalid-records", recordNumbers: [2, 5] });
  });

  it.each([
    ["番号が空", { error: "invalid-records", recordNumbers: [] }],
    ["番号が配列ではない", { error: "invalid-records", recordNumbers: "2" }],
    ["番号が0", { error: "invalid-records", recordNumbers: [0] }],
    ["番号が上限超え", { error: "invalid-records", recordNumbers: [101] }],
    ["番号が小数", { error: "invalid-records", recordNumbers: [1.5] }],
    ["想定外のコード", { error: "other" }],
    ["本文なし", undefined],
  ])("400でも %s は成否不明", (_name, body) => {
    expect(classifyImportResponse(response(400, body), 2, CONFIG)).toEqual({ kind: "unknown" });
  });

  it("413・401・403は対応する結果にする", () => {
    expect(classifyImportResponse(response(413, { error: "too-large" }), 2, CONFIG)).toEqual({
      kind: "too-large",
    });
    expect(classifyImportResponse(response(401, { error: "unauthenticated" }), 2, CONFIG)).toEqual({
      kind: "unauthenticated",
    });
    expect(classifyImportResponse(response(401, undefined), 2, CONFIG)).toEqual({
      kind: "unauthenticated",
    });
    expect(classifyImportResponse(response(403, { error: "forbidden" }), 2, CONFIG)).toEqual({
      kind: "forbidden",
    });
  });

  it("追加されなかったと確定できる失敗（500 save-failed・503 service-unavailable）", () => {
    expect(classifyImportResponse(response(500, { error: "save-failed" }), 2, CONFIG)).toEqual({
      kind: "not-saved",
    });
    expect(
      classifyImportResponse(response(503, { error: "service-unavailable" }), 2, CONFIG),
    ).toEqual({ kind: "not-saved" });
  });

  it.each([
    ["502 result-unknown", response(502, { error: "result-unknown" })],
    ["500 本文なし", response(500, undefined)],
    ["503 本文なし", response(503, undefined)],
    ["404", response(404, { error: "x" })],
    ["405", response(405, { error: "method-not-allowed" })],
    ["201", response(201, { insertedCount: 2 })],
    ["応答なし（通信途絶）", { kind: "no-response" } as FunctionCallResult],
  ])("%s は成否不明", (_name, result) => {
    expect(classifyImportResponse(result, 2, CONFIG)).toEqual({ kind: "unknown" });
  });
});

// 通信を置き換えた模擬。呼ばれた回数と順序を記録する。
function fakeFlow(options?: {
  result?: FunctionCallResult | (() => Promise<FunctionCallResult>);
  reload?: () => Promise<string>;
  config?: Partial<ImportConfig>;
}) {
  const calls: string[] = [];
  const sent: ArrayBuffer[] = [];
  const flow = createImportFlow(
    { ...CONFIG, ...options?.config },
    {
      invoke(bytes) {
        calls.push("invoke");
        sent.push(bytes);
        const result = options?.result ?? { kind: "response", status: 200, body: { insertedCount: 2 } };
        return typeof result === "function" ? result() : Promise.resolve(result);
      },
      reloadList() {
        calls.push("reload");
        return options?.reload ? options.reload() : Promise.resolve("success");
      },
    },
  );
  return { flow, calls, sent };
}

describe("createImportFlow: 送信の流れ", () => {
  it("選んだだけでは通信しない（取消・キャンセル相当は、send を呼ばない）", async () => {
    const { flow, calls } = fakeFlow();
    expect(await flow.select(fileOf(TWO_RECORDS))).toEqual({ kind: "ready", recordCount: 2 });
    expect(flow.hasSelection).toBe(true);
    expect(flow.recordCount).toBe(2);
    expect(calls).toEqual([]);

    flow.clear();
    expect(flow.hasSelection).toBe(false);
    expect(await flow.send()).toEqual({ kind: "ignored" });
    expect(calls).toEqual([]);
  });

  it("確定すると、元のCSVバイト列をそのまま1回送り、成功後に一覧を再取得する", async () => {
    const { flow, calls, sent } = fakeFlow();
    await flow.select(fileOf(TWO_RECORDS));

    expect(await flow.send()).toEqual({ kind: "success", insertedCount: 2, listOutcome: "success" });
    expect(calls).toEqual(["invoke", "reload"]);
    expect(new Uint8Array(sent[0] as ArrayBuffer)).toEqual(bytesOf(TWO_RECORDS));
    // 追加済みのCSVは残らず、同じCSVを続けて送れない。
    expect(flow.hasSelection).toBe(false);
    expect(await flow.send()).toEqual({ kind: "ignored" });
    expect(calls).toEqual(["invoke", "reload"]);
  });

  it("送信中の二重呼び出しでも、関数呼び出しは1回", async () => {
    let release: (value: FunctionCallResult) => void = () => {};
    const { flow, calls } = fakeFlow({
      result: () => new Promise<FunctionCallResult>((resolve) => (release = resolve)),
    });
    await flow.select(fileOf(TWO_RECORDS));

    const first = flow.send();
    expect(flow.sending).toBe(true);
    expect(await flow.send()).toEqual({ kind: "ignored" });
    release({ kind: "response", status: 200, body: { insertedCount: 2 } });
    expect((await first).kind).toBe("success");
    expect(calls.filter((call) => call === "invoke")).toHaveLength(1);
    expect(flow.sending).toBe(false);
  });

  it("成功の件数が送信件数と違えば成否不明で、一覧を更新せず、同じCSVを再送できない", async () => {
    const { flow, calls } = fakeFlow({
      result: { kind: "response", status: 200, body: { insertedCount: 1 } },
    });
    await flow.select(fileOf(TWO_RECORDS));
    expect(await flow.send()).toEqual({ kind: "unknown" });
    expect(flow.hasSelection).toBe(false);
    expect(await flow.send()).toEqual({ kind: "ignored" });
    expect(calls).toEqual(["invoke"]);
  });

  it("通信途絶・例外・502は成否不明で、自動再送せず、選択を消す", async () => {
    for (const result of [
      { kind: "no-response" } as FunctionCallResult,
      { kind: "response", status: 502, body: { error: "result-unknown" } } as FunctionCallResult,
      () => Promise.reject(new Error("secret-connection-detail")),
    ]) {
      const { flow, calls } = fakeFlow({ result });
      await flow.select(fileOf(TWO_RECORDS));
      expect(await flow.send()).toEqual({ kind: "unknown" });
      expect(calls).toEqual(["invoke"]);
      expect(flow.hasSelection).toBe(false);
    }
  });

  it("ログイン切れ（401）では、選んだCSVを消し、一覧を更新しない", async () => {
    const { flow, calls } = fakeFlow({
      result: { kind: "response", status: 401, body: { error: "unauthenticated" } },
    });
    await flow.select(fileOf(TWO_RECORDS));
    expect(await flow.send()).toEqual({ kind: "unauthenticated" });
    expect(flow.hasSelection).toBe(false);
    expect(calls).toEqual(["invoke"]);
  });

  it.each([
    ["形式不正", 400, { error: "invalid-file" }, { kind: "invalid-file" }],
    ["行の不備", 400, { error: "invalid-records", recordNumbers: [2] }, { kind: "invalid-records", recordNumbers: [2] }],
    ["大きすぎる", 413, { error: "too-large" }, { kind: "too-large" }],
    ["権限なし", 403, { error: "forbidden" }, { kind: "forbidden" }],
    ["追加できなかった", 500, { error: "save-failed" }, { kind: "not-saved" }],
  ])("%s では、一覧を更新せず、選択を残す（自動再送はしない）", async (_name, status, body, expected) => {
    const { flow, calls } = fakeFlow({ result: { kind: "response", status, body } });
    await flow.select(fileOf(TWO_RECORDS));
    expect(await flow.send()).toEqual(expected);
    expect(flow.hasSelection).toBe(true);
    expect(calls).toEqual(["invoke"]);
  });

  it("追加成功後に一覧の再取得が失敗しても、成功として返し、再送しない", async () => {
    const { flow, calls } = fakeFlow({ reload: () => Promise.reject(new Error("list-failed")) });
    await flow.select(fileOf(TWO_RECORDS));
    expect(await flow.send()).toEqual({ kind: "success", insertedCount: 2, listOutcome: "error" });
    expect(calls).toEqual(["invoke", "reload"]);
  });
});

describe("createImportFlow: ファイル選択", () => {
  it("上限を超えるサイズは、読み込まずに大きすぎるとする", async () => {
    const { flow } = fakeFlow({ config: { maxBytes: 10 } });
    const file = fileOf("内容\nあいうえお\n");
    expect(await flow.select(file)).toEqual({ kind: "too-large" });
    expect(file.reads).toBe(0);
    expect(flow.hasSelection).toBe(false);
  });

  it("上限ちょうどは許容する", async () => {
    const text = "内容\na\n";
    const { flow } = fakeFlow({ config: { maxBytes: bytesOf(text).byteLength } });
    expect(await flow.select(fileOf(text))).toEqual({ kind: "ready", recordCount: 1 });
  });

  it("形式不正なファイルは選択として保持しない", async () => {
    const { flow } = fakeFlow();
    expect(await flow.select(fileOf("本文\na\n"))).toEqual({ kind: "invalid-file" });
    expect(flow.hasSelection).toBe(false);
  });

  it("選択なし（取消）は empty", async () => {
    const { flow } = fakeFlow();
    await flow.select(fileOf(TWO_RECORDS));
    expect(await flow.select(null)).toEqual({ kind: "empty" });
    expect(flow.hasSelection).toBe(false);
  });

  it("読み込み中に選び直した場合、古い読み込みの結果は保持しない", async () => {
    const { flow } = fakeFlow();
    let release: (value: ArrayBuffer) => void = () => {};
    const slowBytes = bytesOf("内容\nold\n");
    const slow: ImportFile = {
      size: slowBytes.byteLength,
      arrayBuffer: () => new Promise<ArrayBuffer>((resolve) => (release = resolve)),
    };

    const first = flow.select(slow);
    const second = flow.select(fileOf("内容\nnew1\nnew2\n"));
    expect(await second).toEqual({ kind: "ready", recordCount: 2 });
    release(slowBytes.buffer.slice(0) as ArrayBuffer);
    expect(await first).toEqual({ kind: "empty" });
    expect(flow.recordCount).toBe(2);
    expect(flow.hasSelection).toBe(true);
  });
});
