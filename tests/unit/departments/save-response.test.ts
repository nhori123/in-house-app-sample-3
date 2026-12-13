import { describe, expect, it, vi } from "vitest";
import { updateDepartment } from "../../../src/features/departments/client.ts";

const fields = { key: "id", label: "name", parentKey: "parent_id", order: "sort_order" } as const;
const selected = { key: 16, label: "1課", parentKey: 3, order: 30 };
const originalWithSameName = { key: 7, label: "1課", parentKey: 3, order: 10 };
const input = { label: "確認用部署", parentKey: "2", order: "40" };

function mockUpdate(data: unknown, status = 200, error: unknown = null) {
  const select = vi.fn().mockResolvedValue({ data, status, error });
  const eq = vi.fn().mockReturnValue({ select });
  const update = vi.fn().mockReturnValue({ eq });
  return { update, eq, select };
}

describe("部署の編集・異動", () => {
  it("同名の別部署があっても、選択したIDに絞った更新でそのIDが1件返れば成功する", async () => {
    const { update, eq, select } = mockUpdate([{ id: selected.key }]);
    expect(await updateDepartment(selected, input, fields, update)).toEqual({
      kind: "confirmed", key: selected.key,
    });
    expect(update).toHaveBeenCalledExactlyOnceWith({
      name: "確認用部署", parent_id: 2, sort_order: 40,
    });
    expect(eq).toHaveBeenCalledExactlyOnceWith("id", selected.key);
    expect(eq).not.toHaveBeenCalledWith("id", originalWithSameName.key);
    expect(select).toHaveBeenCalledExactlyOnceWith("id");
  });

  it("入力で変更した列だけを送信する", async () => {
    const { update } = mockUpdate([{ id: selected.key }]);
    await updateDepartment(selected, { label: selected.label, parentKey: "", order: "30" }, fields, update);
    expect(update).toHaveBeenCalledExactlyOnceWith({ parent_id: null });
  });

  it("変更がなければ更新を送信しない", async () => {
    const { update } = mockUpdate([]);
    expect(await updateDepartment(
      selected, { label: selected.label, parentKey: "3", order: "30" }, fields, update,
    )).toEqual({ kind: "unchanged" });
    expect(update).not.toHaveBeenCalled();
  });

  it("入力不正なら更新を送信しない", async () => {
    const { update } = mockUpdate([]);
    expect(await updateDepartment(selected, { ...input, order: "-1" }, fields, update)).toMatchObject({
      kind: "invalid", fields: { order: true },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ["0件", []],
    ["複数件", [{ id: selected.key }, { id: originalWithSameName.key }]],
    ["同名の別部署ID", [{ id: originalWithSameName.key }]],
    ["ID欠落", [{}]],
  ])("%sの返却を成功と判定しない", async (_description, data) => {
    const { update } = mockUpdate(data);
    expect(await updateDepartment(selected, input, fields, update)).toEqual({ kind: "unknown" });
    expect(update).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, "rejected"],
    [401, "auth-error"],
    [500, "unknown"],
  ])("HTTP %sを成功と判定しない", async (status, kind) => {
    const { update } = mockUpdate(null, status, {});
    expect(await updateDepartment(selected, input, fields, update)).toEqual({ kind });
  });

  it("通信失敗で成功と判定せず、再送信を行わない", async () => {
    const { update, select } = mockUpdate(null);
    select.mockRejectedValueOnce(new Error("network"));
    expect(await updateDepartment(selected, input, fields, update)).toEqual({ kind: "unknown" });
    expect(update).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(1);
  });
});
