import { describe, expect, it } from "vitest";

import {
  classifySampleUpdateResponse,
  isConfirmedSampleInsertResponse,
} from "../../../src/features/sample/logic.ts";

const ID_FIELD = "id";
const CONTENT_FIELD = "content";
const VALID_ROW = { id: 1, content: "架空の確認内容" };

describe("isConfirmedSampleInsertResponse", () => {
  it("accepts exactly one row with the required field types", () => {
    // 1件のINSERTに対して正しい形式の1行が返った場合だけ保存確認済みとする。
    expect(
      isConfirmedSampleInsertResponse([VALID_ROW], ID_FIELD, CONTENT_FIELD),
    ).toBe(true);
  });

  it("rejects an empty row array", () => {
    // 返却が0行では保存された行を確認できないため、成功とは判定しない。
    expect(isConfirmedSampleInsertResponse([], ID_FIELD, CONTENT_FIELD)).toBe(
      false,
    );
  });

  it("rejects multiple returned rows", () => {
    // 1件のINSERTに複数行が返る想定外応答は、成功とは判定しない。
    expect(
      isConfirmedSampleInsertResponse(
        [VALID_ROW, { id: 2, content: "別の架空内容" }],
        ID_FIELD,
        CONTENT_FIELD,
      ),
    ).toBe(false);
  });

  it.each([null, VALID_ROW, "not-an-array"])(
    "rejects a non-array response: %j",
    (value) => {
      // `.select()`の返却形式が配列でなければ、保存結果を確認できないものとして扱う。
      expect(
        isConfirmedSampleInsertResponse(value, ID_FIELD, CONTENT_FIELD),
      ).toBe(false);
    },
  );

  it.each([
    [{ content: "IDなし" }],
    [{ id: "1", content: "IDの型が不正" }],
    [{ id: 1 }],
    [{ id: 1, content: 100 }],
  ])("rejects a row with an invalid shape: %j", (value) => {
    // IDは数値、内容は文字列という画面表示に必要な形式を満たさない行を拒否する。
    expect(
      isConfirmedSampleInsertResponse(value, ID_FIELD, CONTENT_FIELD),
    ).toBe(false);
  });
});

describe("classifySampleUpdateResponse", () => {
  it("confirms exactly one valid row with the requested ID", () => {
    // 正しい形式の1行かつ対象ID一致の場合だけ、更新確認済みとして返却行を渡す。
    expect(
      classifySampleUpdateResponse([VALID_ROW], 1, ID_FIELD, CONTENT_FIELD),
    ).toEqual({ outcome: "confirmed", row: VALID_ROW });
  });

  it.each([
    ["zero rows", []],
    ["multiple rows", [VALID_ROW, { id: 2, content: "別の架空内容" }]],
    ["null", null],
    ["an object", VALID_ROW],
    ["a string", "not-an-array"],
  ])("keeps the panel open as a save error for %s", (_caseName, value) => {
    // 件数や配列形式を確認できない応答は、従来どおり入力を残す保存エラーにする。
    expect(
      classifySampleUpdateResponse(value, 1, ID_FIELD, CONTENT_FIELD),
    ).toEqual({ outcome: "save-error" });
  });

  it.each([
    ["a missing ID", [{ content: "IDなし" }]],
    ["an invalid ID type", [{ id: "1", content: "IDの型が不正" }]],
    ["missing content", [{ id: 1 }]],
    ["an invalid content type", [{ id: 1, content: 100 }]],
    ["another ID", [{ id: 2, content: "別ID" }]],
  ])("treats %s as an unknown result", (_caseName, value) => {
    // 1行でも形式不正または別IDなら、更新成功と断定せず一覧再読込を求める。
    expect(
      classifySampleUpdateResponse(value, 1, ID_FIELD, CONTENT_FIELD),
    ).toEqual({ outcome: "result-unknown" });
  });
});
