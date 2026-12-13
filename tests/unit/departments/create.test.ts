import { describe, expect, it, vi } from "vitest";
import { createDepartment } from "../../../src/features/departments/client.ts";

const fields = { key: "id", label: "name", parentKey: "parent_id", order: "sort_order" } as const;
const input = { label: "1課", parentKey: "3", order: "30" };
const existingKeys = new Set([7]);

describe("部署の追加", () => {
  it("入力不正ならPOSTを送らない", async () => {
    const insert = vi.fn();
    const result = await createDepartment({ ...input, label: " 1課" }, fields, existingKeys, insert);
    expect(result.kind).toBe("invalid");
    expect(insert).not.toHaveBeenCalled();
  });

  it("親・名前・表示順を1回送信し、新規IDが1件返った場合に成功とする", async () => {
    const insert = vi.fn().mockResolvedValue({ data: [{ id: 15 }], error: null, status: 201 });
    expect(await createDepartment(input, fields, existingKeys, insert)).toEqual({
      kind: "confirmed", key: 15,
    });
    expect(insert).toHaveBeenCalledExactlyOnceWith({ name: "1課", parent_id: 3, sort_order: 30 });
  });

  it("最上位に追加する場合は親IDにNULLを送る", async () => {
    const insert = vi.fn().mockResolvedValue({ data: [{ id: 15 }], error: null, status: 201 });
    await createDepartment({ ...input, parentKey: "" }, fields, existingKeys, insert);
    expect(insert).toHaveBeenCalledExactlyOnceWith({ name: "1課", parent_id: null, sort_order: 30 });
  });

  it.each([
    ["0件", []],
    ["複数件", [{ id: 15 }, { id: 16 }]],
    ["ID欠落", [{}]],
    ["不正ID", [{ id: 0 }]],
    ["一覧にあるID", [{ id: 7 }]],
  ])("%sの応答を成功と判定しない", async (_name, data) => {
    const insert = vi.fn().mockResolvedValue({ data, error: null, status: 201 });
    expect(await createDepartment(input, fields, existingKeys, insert)).toEqual({ kind: "unknown" });
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, "rejected"],
    [401, "auth-error"],
    [500, "unknown"],
  ])("HTTP %sのAPIエラーを成功と判定しない", async (status, kind) => {
    const insert = vi.fn().mockResolvedValue({ data: null, error: {}, status });
    expect(await createDepartment(input, fields, existingKeys, insert)).toEqual({ kind });
  });

  it("通信が失敗しても再送信しない", async () => {
    const insert = vi.fn().mockRejectedValue(new Error("network"));
    expect(await createDepartment(input, fields, existingKeys, insert)).toEqual({ kind: "unknown" });
    expect(insert).toHaveBeenCalledTimes(1);
  });
});
