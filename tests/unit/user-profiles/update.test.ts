import { describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import {
  updateAccessState,
  updateUserProfile as saveProfile,
  validateUserProfileInput as validateInput,
  type UserProfileInput,
} from "../../../src/features/user-profiles/client.ts";
import type { Database } from "../../../src/types/database.types.ts";

const fields = {
  key: "user_id",
  label: "display_name",
  email: "email",
  order: "sort_order",
  departmentKey: "department_id",
  active: "is_active",
} as const;

// 実利用者の値は使わず、架空の行で判定を確認する。
const selected = { key: "test-user-1", label: "架空の利用者", order: 10, departmentKey: null };
const departments = new Map([[12, "本部"], [27, "本部 › 支店"]]);
const input = (overrides: Partial<UserProfileInput> = {}): UserProfileInput => ({
  label: "架空の利用者", order: "10", orderBadInput: false, department: "", ...overrides,
});
const saved = (overrides: Record<string, unknown> = {}) => ({
  user_id: "test-user-1", display_name: "変更後", sort_order: 10, department_id: null, ...overrides,
});
const ok = (data: unknown) => ({ data, error: null, status: 200 });

const validateUserProfileInput = (value: UserProfileInput) => validateInput(value, departments);
const updateUserProfile = (
  row: Parameters<typeof saveProfile>[0],
  value: UserProfileInput,
  listFields: typeof fields,
  update: Parameters<typeof saveProfile>[4],
) => saveProfile(row, value, listFields, departments, update);

function fakeUpdate(response: unknown) {
  const select = vi.fn().mockResolvedValue(response);
  const eq = vi.fn(() => ({ select }));
  const update = vi.fn(() => ({ eq }));
  return { update, eq, select };
}

const stateTarget = { key: "test-user-2", active: true };
const stateRow = { user_id: stateTarget.key, is_active: false };

function fakeAccessClient() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const client = createClient<Database>("https://example.test", "test-publishable-key", {
    global: { fetch },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return {
    fetch,
    update: (payload: Database["public"]["Tables"]["user_access"]["Update"]) =>
      client.from("user_access").update(payload),
  };
}

function jsonResponse(data: unknown, status = 200) {
  return Response.json(data, { status });
}

describe("利用状態の変更", () => {
  it.each([true, false])("旧状態が %s の1行だけを条件付きで変更する", async (active) => {
    const { fetch, update } = fakeAccessClient();
    fetch.mockResolvedValueOnce(jsonResponse([{ ...stateRow, is_active: !active }]));

    expect(await updateAccessState({ ...stateTarget, active }, fields, update)).toEqual({ kind: "confirmed" });
    expect(fetch).toHaveBeenCalledOnce();
    const [requestInput, init] = fetch.mock.calls[0]!;
    const request = new Request(requestInput, init);
    const url = new URL(request.url);
    expect(request.method).toBe("PATCH");
    expect(url.pathname).toBe("/rest/v1/user_access");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      user_id: `eq.${stateTarget.key}`,
      is_active: `eq.${active}`,
      select: "user_id,is_active",
    });
    expect(request.headers.get("Prefer")).toContain("return=representation");
    expect(await request.json()).toEqual({ is_active: !active });
  });

  it("同じ旧状態で再度更新しても、空配列は成功にしない", async () => {
    const { fetch, update } = fakeAccessClient();
    fetch.mockResolvedValueOnce(jsonResponse([stateRow])).mockResolvedValueOnce(jsonResponse([]));

    expect(await updateAccessState(stateTarget, fields, update)).toEqual({ kind: "confirmed" });
    expect(await updateAccessState(stateTarget, fields, update)).toEqual({ kind: "rejected" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["複数行", [stateRow, stateRow]],
    ["別ID", [{ ...stateRow, user_id: "test-user-3" }]],
    ["状態不一致", [{ ...stateRow, is_active: true }]],
    ["状態の型違い", [{ ...stateRow, is_active: "false" }]],
    ["配列ではない", stateRow],
    ["空の応答", null],
    ["不正な行", [null]],
  ])("200でも%sの応答は成否不明とする", async (_label, data) => {
    const { fetch, update } = fakeAccessClient();
    fetch.mockResolvedValueOnce(jsonResponse(data));
    expect(await updateAccessState(stateTarget, fields, update)).toEqual({ kind: "unknown" });
  });

  it.each([
    [401, "auth-error"],
    [403, "rejected"],
    [408, "unknown"],
    [503, "unknown"],
  ])("HTTP %i を %s として扱い、PATCHを再送しない", async (status, kind) => {
    const { fetch, update } = fakeAccessClient();
    fetch.mockResolvedValueOnce(jsonResponse({ code: "test-error", message: "mock" }, status));
    expect(await updateAccessState(stateTarget, fields, update)).toEqual({ kind });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("通信途絶時は成否不明とし、PATCHを再送しない", async () => {
    const { fetch, update } = fakeAccessClient();
    fetch.mockRejectedValueOnce(new TypeError("mock connection lost"));
    expect(await updateAccessState(stateTarget, fields, update)).toEqual({ kind: "unknown" });
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("名簿の入力判定", () => {
  it("表示名の前後の空白を除く", () => {
    expect(validateUserProfileInput(input({ label: " 　架空 の利用者\t" }))).toMatchObject({
      invalid: { label: false, order: false }, label: "架空 の利用者",
    });
  });

  it.each(["", "   ", "　"])("空欄や空白だけの表示名は未設定にする: %j", (label) => {
    expect(validateUserProfileInput(input({ label })).label).toBeNull();
  });

  it.each([
    ["あ".repeat(100), false],
    ["𠮷".repeat(100), false],
    [` ${"あ".repeat(100)} `, false],
    ["あ".repeat(101), true],
  ])("表示名は100文字まで受け付ける（%#）", (label, invalid) => {
    expect(validateUserProfileInput(input({ label })).invalid.label).toBe(invalid);
  });

  it.each([
    ["", null],
    ["0", 0],
    ["2147483647", 2147483647],
  ])("表示順%jを受け付ける", (order, expected) => {
    expect(validateUserProfileInput(input({ order }))).toMatchObject({
      invalid: { order: false }, order: expected,
    });
  });

  it.each(["-1", "1.5", "1e3", "2147483648", " ", "abc"])("表示順%jは入力エラーにする", (order) => {
    expect(validateUserProfileInput(input({ order })).invalid.order).toBe(true);
  });

  it("数値と解釈できない入力は、空欄にせず入力エラーにする", () => {
    expect(validateUserProfileInput(input({ order: "", orderBadInput: true })).invalid.order).toBe(true);
  });
});

describe("名簿の更新", () => {
  it.each([
    input({ label: "あ".repeat(101) }),
    input({ order: "-1" }),
    input({ order: "", orderBadInput: true }),
  ])("入力が不正な場合は通信しない（%#）", async (value) => {
    const { update } = fakeUpdate(ok([saved()]));
    expect(await updateUserProfile(selected, value, fields, update)).toMatchObject({ kind: "invalid" });
    expect(update).not.toHaveBeenCalled();
  });

  it.each([input(), input({ label: " 架空の利用者 ", order: "010" })])(
    "変更がない場合は通信しない（%#）",
    async (value) => {
      const { update } = fakeUpdate(ok([saved()]));
      expect(await updateUserProfile(selected, value, fields, update)).toEqual({ kind: "unchanged" });
      expect(update).not.toHaveBeenCalled();
    },
  );

  it("未設定の行を空欄のまま保存しても通信しない", async () => {
    const { update } = fakeUpdate(ok([saved()]));
    const unset = { ...selected, label: null, order: null };
    expect(await updateUserProfile(unset, input({ label: "  ", order: "" }), fields, update))
      .toEqual({ kind: "unchanged" });
    expect(update).not.toHaveBeenCalled();
  });

  it("変更した表示名だけを、対象IDに限定して送る", async () => {
    const { update, eq, select } = fakeUpdate(ok([saved()]));
    const result = await updateUserProfile(selected, input({ label: " 変更後 " }), fields, update);

    expect(update).toHaveBeenCalledExactlyOnceWith({ display_name: "変更後" });
    expect(eq).toHaveBeenCalledExactlyOnceWith("user_id", "test-user-1");
    expect(select).toHaveBeenCalledExactlyOnceWith("user_id,display_name,sort_order,department_id");
    expect(result).toEqual({
      kind: "confirmed", row: { key: "test-user-1", label: "変更後", order: 10, departmentKey: null },
    });
  });

  it("変更した表示順だけを送り、0を保存できる", async () => {
    const { update } = fakeUpdate(ok([saved({ display_name: "架空の利用者", sort_order: 0 })]));
    const result = await updateUserProfile(selected, input({ order: "0" }), fields, update);
    expect(update).toHaveBeenCalledExactlyOnceWith({ sort_order: 0 });
    expect(result).toMatchObject({ kind: "confirmed", row: { order: 0 } });
  });

  it("空欄にした表示名と表示順は、NULLを送って消去する", async () => {
    const { update } = fakeUpdate(ok([saved({ display_name: null, sort_order: null })]));
    const result = await updateUserProfile(selected, input({ label: "", order: "" }), fields, update);
    expect(update).toHaveBeenCalledExactlyOnceWith({ display_name: null, sort_order: null });
    expect(result).toMatchObject({ kind: "confirmed", row: { label: null, order: null } });
  });

  it.each([
    { current: null, next: "12", expected: 12 },
    { current: 12, next: "27", expected: 27 },
    { current: 27, next: "", expected: null },
  ])("所属だけを設定・変更・解除する（%#）", async ({ current, next, expected }) => {
    const { update } = fakeUpdate(ok([saved({ department_id: expected })]));
    const result = await updateUserProfile({ ...selected, departmentKey: current }, input({ department: next }), fields, update);
    expect(update).toHaveBeenCalledExactlyOnceWith({ department_id: expected });
    expect(result).toMatchObject({ kind: "confirmed", row: { departmentKey: expected } });
  });

  it.each([null, "99", "012", "0", "1.5", "9007199254740992"])(
    "部署の候補にない選択値 %j は送信しない",
    async (department) => {
      const { update } = fakeUpdate(ok([saved()]));
      const result = await updateUserProfile(selected, input({ department }), fields, update);
      expect(result).toMatchObject({ kind: "invalid", fields: { department: true } });
      expect(update).not.toHaveBeenCalled();
    },
  );

  it("部署が削除されて外部キー違反が返った場合は、所属先を再確認するエラーにする", async () => {
    const { update } = fakeUpdate({ data: null, error: { code: "23503" }, status: 409 });
    const result = await updateUserProfile(selected, input({ department: "12" }), fields, update);
    expect(result).toEqual({ kind: "department-unavailable" });
    expect(update).toHaveBeenCalledOnce();
  });

  const change = input({ label: "変更後" });

  it.each([
    ["0件", ok([])],
    ["2件", ok([saved(), saved()])],
    ["配列ではない応答", ok(null)],
    ["400", { data: null, error: {}, status: 400 }],
    ["403", { data: null, error: {}, status: 403 }],
    ["他の409", { data: null, error: { code: "23505" }, status: 409 }],
  ])("%sは保存できなかったものとして扱う", async (_name, response) => {
    expect(await updateUserProfile(selected, change, fields, fakeUpdate(response).update))
      .toEqual({ kind: "rejected" });
  });

  it.each([
    ["別のID", ok([saved({ user_id: "test-user-2" })])],
    ["行ではない値", ok([null])],
    ["表示名の形式不正", ok([saved({ display_name: 1 })])],
    ["表示順の欠落", ok([saved({ sort_order: undefined })])],
    ["所属IDの欠落", ok([saved({ department_id: undefined })])],
    ["所属IDの型が不正", ok([saved({ department_id: "12" })])],
    ["所属IDの範囲が不正", ok([saved({ department_id: Number.MAX_SAFE_INTEGER + 1 })])],
    ["想定外の成功ステータス", { data: [saved()], error: null, status: 204 }],
    ["408", { data: null, error: {}, status: 408 }],
    ["500", { data: null, error: {}, status: 500 }],
    ["通信エラーの応答", { data: null, error: {}, status: 0 }],
  ])("%sは成功にせず、結果不明にする", async (_name, response) => {
    expect(await updateUserProfile(selected, change, fields, fakeUpdate(response).update))
      .toEqual({ kind: "unknown" });
  });

  it("401は認証切れにする", async () => {
    const { update } = fakeUpdate({ data: null, error: {}, status: 401 });
    expect(await updateUserProfile(selected, change, fields, update)).toEqual({ kind: "auth-error" });
  });

  it("例外は結果不明とし、再送信しない", async () => {
    const select = vi.fn().mockRejectedValue(new Error("network error"));
    const update = vi.fn(() => ({ eq: () => ({ select }) }));
    expect(await updateUserProfile(selected, change, fields, update)).toEqual({ kind: "unknown" });
    expect(update).toHaveBeenCalledOnce();
  });
});
