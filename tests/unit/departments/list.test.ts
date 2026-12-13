import { describe, expect, it, vi } from "vitest";
import { loadDepartmentList } from "../../../src/features/departments/client.ts";

const fields = {
  key: "id",
  label: "name",
  parentKey: "parent_id",
  order: "sort_order",
} as const;

const row = (id: number, name: string, parent_id: number | null, sort_order: number) => ({
  id, name, parent_id, sort_order,
});

describe("部署の一覧取得", () => {
  it("親子関係と表示順を維持し、同名行の所属経路を区別する", async () => {
    const fetchPage = vi.fn().mockResolvedValue({
      data: [
        row(1, "第一本部", null, 10),
        row(2, "第二本部", null, 10),
        row(3, "一支店", 1, 20),
        row(4, "一支店", 2, 10),
        row(5, "二支店", 1, 10),
      ],
      count: 5, error: null, status: 200,
    });

    const result = await loadDepartmentList(fetchPage, fields);

    expect(fetchPage).toHaveBeenCalledExactlyOnceWith(0);
    expect(result).toMatchObject({
      kind: "success",
      roots: [
        { key: 1, children: [{ key: 5 }, { key: 3 }] },
        { key: 2, children: [{ key: 4 }] },
      ],
      options: [
        { key: 1, path: "第一本部" },
        { key: 5, path: "第一本部 › 二支店" },
        { key: 3, path: "第一本部 › 一支店" },
        { key: 2, path: "第二本部" },
        { key: 4, path: "第二本部 › 一支店" },
      ],
    });
  });

  it("正常な0件を空一覧として扱う", async () => {
    const fetchPage = vi.fn().mockResolvedValue({ data: [], count: 0, error: null, status: 200 });
    expect(await loadDepartmentList(fetchPage, fields)).toEqual({
      kind: "success", roots: [], options: [],
    });
    expect(fetchPage).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("複数回のGETに分かれた親子を一覧にまとめる", async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce({ data: [row(1, "本部", null, 0)], count: 2, error: null, status: 206 })
      .mockResolvedValueOnce({ data: [row(2, "支店", 1, 0)], count: 2, error: null, status: 206 });

    expect(await loadDepartmentList(fetchPage, fields)).toMatchObject({
      kind: "success", roots: [{ key: 1, children: [{ key: 2 }] }],
    });
    expect(fetchPage.mock.calls).toEqual([[0], [1]]);
  });

  it.each([
    [500, "error"],
    [401, "auth-error"],
  ])("HTTP %sのAPIエラーを空一覧として扱わない", async (status, kind) => {
    const fetchPage = vi.fn().mockResolvedValue({ data: null, count: null, error: {}, status });
    expect(await loadDepartmentList(fetchPage, fields)).toEqual({ kind });
  });

  it("通信失敗を空一覧として扱わない", async () => {
    const fetchPage = vi.fn().mockRejectedValue(new Error("network error"));
    expect(await loadDepartmentList(fetchPage, fields)).toEqual({ kind: "error" });
  });

  it.each([
    [row(1, "支店", 9, 0)],
    [row(1, "本部", 2, 0), row(2, "支店", 1, 0)],
  ].map((data) => [data]))("不完全な親子関係を表示しない", async (data) => {
    const fetchPage = vi.fn().mockResolvedValue({ data, count: data.length, error: null, status: 200 });
    expect(await loadDepartmentList(fetchPage, fields)).toEqual({ kind: "error" });
  });
});
