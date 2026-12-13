import { describe, expect, it } from "vitest";

import {
  isSampleContentUnchanged,
  validateSampleContent,
} from "../../../src/features/sample/logic.ts";

describe("validateSampleContent", () => {
  const boundaryCases: Array<[string, string, boolean]> = [
    ["1 character", "あ", true],
    ["200 characters", "あ".repeat(200), true],
    ["201 characters", "あ".repeat(201), false],
  ];

  it("removes leading and trailing whitespace before validation", () => {
    // 保存前と同じ正規化を行い、文字列内部の空白と改行は残す。
    const result = validateSampleContent(" \t先頭\n内部の空白 末尾\r\n ");

    expect(result).toEqual({
      normalizedContent: "先頭\n内部の空白 末尾",
      isValid: true,
    });
  });

  it.each(["", "   ", "\t\r\n", "　　"])(
    "rejects empty or whitespace-only input: %j",
    (value) => {
      // 空文字と空白だけの入力は、正規化すると保存内容がなくなるため拒否する。
      expect(validateSampleContent(value)).toEqual({
        normalizedContent: "",
        isValid: false,
      });
    },
  );

  it.each(boundaryCases)("validates the %s boundary", (_caseName, value, isValid) => {
    // Sample仕様の下限・上限と、上限を超える入力を確認する。
    const result = validateSampleContent(value);

    expect(result.normalizedContent).toBe(value);
    expect(result.isValid).toBe(isValid);
  });

  it("counts Unicode code points instead of UTF-16 code units", () => {
    // 絵文字はJavaScriptの文字列長では2だが、画面仕様では1コードポイントとして数える。
    const value = "😀".repeat(200);
    const result = validateSampleContent(value);

    expect(value.length).toBe(400);
    expect(result.normalizedContent).toBe(value);
    expect(result.isValid).toBe(true);
  });
});

describe("isSampleContentUnchanged", () => {
  it("reports content equal to the original value as unchanged", () => {
    // 元の値と同じ場合はData APIへ更新を送らない判定にする。
    expect(isSampleContentUnchanged("変更前", "変更前")).toBe(true);
  });

  it("reports different content as changed", () => {
    // 元の値と異なる場合だけ更新処理へ進める判定にする。
    expect(isSampleContentUnchanged("変更後", "変更前")).toBe(false);
  });
});
