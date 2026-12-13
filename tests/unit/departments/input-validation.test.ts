import { describe, expect, it } from "vitest";
import { validateDepartmentInput } from "../../../src/features/departments/client.ts";

const input = { label: "部署", parentKey: "", order: "0" };

describe("部署の入力", () => {
  it.each([
    ["", true],
    ["課", false],
    ["𠮷".repeat(100), false],
    ["課".repeat(101), true],
    [" 課", true],
    ["課　", true],
    ["第一 課", false],
  ])("部署名の文字数と前後の空白を検証する", (label, invalid) => {
    expect(validateDepartmentInput({ ...input, label }).invalid.label).toBe(invalid);
  });

  it.each([
    ["0", false],
    ["10", false],
    ["-1", true],
    ["1.5", true],
    ["", true],
    ["2147483647", false],
    ["2147483648", true],
  ])("表示順 %s の範囲と整数形式を検証する", (order, invalid) => {
    expect(validateDepartmentInput({ ...input, order }).invalid.order).toBe(invalid);
  });

  it.each([
    ["", false, null],
    ["3", false, 3],
    ["abc", true, NaN],
  ])("親部署の選択値 %s を検証する", (parentKey, invalid, value) => {
    const result = validateDepartmentInput({ ...input, parentKey });
    expect(result.invalid.parentKey).toBe(invalid);
    expect(result.parentKey).toBe(value);
  });
});
