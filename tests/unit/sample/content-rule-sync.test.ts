import { describe, expect, it } from "vitest";

import { validateSampleContent } from "../../../src/features/sample/logic.ts";
import { validateCsvBytes } from "../../../supabase/functions/sample-import/csv-validation.ts";

// 「内容」の入力ルール（前後の空白を除いて1〜200文字）は、画面側（src/features/sample/logic.ts）と
// CSV一括追加の関数側（supabase/functions/sample-import/csv-validation.ts）の2か所に書いてある。
// 片方だけ変更した修正漏れを検知するため、同じ入力に対する両者の判定が一致することを確認する。

const encoder = new TextEncoder();

// 1つの内容を、引用符で囲んだ1列のCSVとして関数側の検証へ渡す。
function validateByFunction(value: string) {
  const quoted = `"${value.replaceAll('"', '""')}"`;
  return validateCsvBytes(encoder.encode(`内容\n${quoted}\n`));
}

const cases: Array<[string, string]> = [
  ["空文字", ""],
  ["半角スペースだけ", "   "],
  ["全角スペースだけ", "　　"],
  ["タブと改行だけ", "\t\n\r\n"],
  ["1文字", "あ"],
  ["前後に半角空白", "  内容  "],
  ["前後に全角空白とタブ", "　内容\t"],
  ["途中の空白と改行は残す", "上の行\n下の行"],
  ["二重引用符を含む", '彼は"はい"と言った'],
  ["200文字", "あ".repeat(200)],
  ["201文字", "あ".repeat(201)],
  ["絵文字200個（コードポイント200）", "😀".repeat(200)],
  ["絵文字201個（コードポイント201）", "😀".repeat(201)],
  ["空白を含めて202文字だが除くと200文字", ` ${"あ".repeat(200)} `],
  ["空白を除いても201文字", ` ${"あ".repeat(201)} `],
];

describe("内容のルール：画面側と関数側の一致", () => {
  it.each(cases)("%s", (_name, value) => {
    const byScreen = validateSampleContent(value);
    const byFunction = validateByFunction(value);

    if (byScreen.isValid) {
      expect(byFunction).toEqual({
        kind: "valid",
        contents: [byScreen.normalizedContent],
      });
    } else {
      expect(byFunction).toEqual({ kind: "invalid-records", recordNumbers: [1] });
    }
  });

  it("検証に使う入力に、合格と不合格の両方が含まれる（一致確認が形骸化していない）", () => {
    const validCount = cases.filter(([, v]) => validateSampleContent(v).isValid).length;
    expect(validCount).toBeGreaterThan(0);
    expect(validCount).toBeLessThan(cases.length);
  });
});
