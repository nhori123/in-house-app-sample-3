import { describe, expect, it, vi } from "vitest";
import { deleteDepartment } from "../../../src/features/departments/client.ts";

function deleteQuery(response: { data: unknown; status: number; error: unknown }) {
  const select = vi.fn().mockResolvedValue(response);
  const eq = vi.fn().mockReturnValue({ select });
  const remove = vi.fn().mockReturnValue({ eq });
  return { remove, eq, select };
}

describe("deleteDepartment", () => {
  it("does not send a DELETE when cancelled", async () => {
    const remove = vi.fn();
    await expect(deleteDepartment(17, false, "id", remove))
      .resolves.toEqual({ kind: "cancelled" });
    expect(remove).not.toHaveBeenCalled();
  });

  it("sends one DELETE filtered by the selected ID when names match", async () => {
    const departments = [{ id: 3, name: "1課" }, { id: 17, name: "1課" }];
    const selected = departments[1]!;
    const { remove, eq, select } = deleteQuery({
      data: [{ id: selected.id }], status: 200, error: null,
    });

    await expect(deleteDepartment(selected.id, true, "id", remove))
      .resolves.toEqual({ kind: "confirmed", key: selected.id });
    expect(remove).toHaveBeenCalledExactlyOnceWith();
    expect(eq).toHaveBeenCalledExactlyOnceWith("id", selected.id);
    expect(select).toHaveBeenCalledExactlyOnceWith("id");
  });

  it.each([
    { name: "no rows", data: [] },
    { name: "multiple rows", data: [{ id: 17 }, { id: 3 }] },
    { name: "different ID", data: [{ id: 3 }] },
    { name: "invalid ID", data: [{ id: "17" }] },
    { name: "non-array data", data: { id: 17 } },
  ])("does not confirm $name", async ({ data }) => {
    const { remove } = deleteQuery({ data, status: 200, error: null });
    await expect(deleteDepartment(17, true, "id", remove))
      .resolves.toEqual({ kind: "unknown" });
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "foreign-key rejection", status: 409, code: "23503", kind: "rejected" },
    { name: "expired authentication", status: 401, code: "PGRST303", kind: "auth-error" },
    { name: "network failure", status: 0, code: "", kind: "unknown" },
  ])("does not confirm a $name", async ({ status, code, kind }) => {
    const { remove } = deleteQuery({ data: null, status, error: { code } });
    await expect(deleteDepartment(17, true, "id", remove)).resolves.toEqual({ kind });
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("does not retry a rejected network promise", async () => {
    const { remove, select } = deleteQuery({ data: null, status: 0, error: null });
    select.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(deleteDepartment(17, true, "id", remove))
      .resolves.toEqual({ kind: "unknown" });
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
