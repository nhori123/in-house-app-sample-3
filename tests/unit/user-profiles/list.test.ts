import { describe, expect, it, vi } from "vitest";
import { loadDepartmentList } from "../../../src/features/departments/client.ts";
import {
  filterList,
  loadUserProfilePage,
  resolveDepartmentPaths,
  sortList,
  type ListKind,
  type UserProfileRow,
} from "../../../src/features/user-profiles/client.ts";

const fields = {
  key: "user_id",
  label: "display_name",
  email: "email",
  order: "sort_order",
  departmentKey: "department_id",
  active: "is_active",
} as const;

// 実利用者の値は使わず、架空の行で判定を確認する。
const row = (id: number, overrides: Record<string, unknown> = {}) => ({
  user_id: `test-user-${id}`,
  display_name: null,
  email: null,
  sort_order: null,
  department_id: null,
  is_active: true,
  ...overrides,
});
const rows = (from: number, length: number) => Array.from({ length }, (_, index) => row(from + index));
const ok = (data: unknown, count: number, status = 200) => ({ data, count, error: null, status });
const failed = (status: number) => ({ data: null, count: null, error: {}, status });

function load(
  page: number,
  fetchRange: (from: number, to: number) => PromiseLike<ReturnType<typeof ok> | ReturnType<typeof failed>>,
  kind: ListKind = "normal",
  fetchCount = vi.fn(),
) {
  return loadUserProfilePage(page, 10, kind, fields, fetchRange, fetchCount);
}

function fakeQuery() {
  const query = {
    is: vi.fn(() => query),
    or: vi.fn(() => query),
    order: vi.fn(() => query),
  };
  return query;
}

describe("名簿の所属部署の表示", () => {
  const departmentFields = { key: "id", label: "name", parentKey: "parent_id", order: "sort_order" } as const;
  const profile = (key: string, departmentKey: number | null): UserProfileRow => ({
    key, departmentKey, label: null, email: null, order: null, active: true,
  });

  it("部署管理と同じ経路を使い、最上位・3階層・同名部署・未所属を表示する", async () => {
    const data = [
      { id: 1, name: "第一本部", parent_id: null, sort_order: 1 },
      { id: 2, name: "第二本部", parent_id: null, sort_order: 2 },
      { id: 3, name: "支店", parent_id: 1, sort_order: 1 },
      { id: 4, name: "支店", parent_id: 2, sort_order: 1 },
      { id: 5, name: "営業課", parent_id: 3, sort_order: 1 },
      { id: 6, name: "営業課", parent_id: 4, sort_order: 1 },
    ];
    const departments = await loadDepartmentList(async () => ok(data, data.length), departmentFields);
    if (departments.kind !== "success") throw new Error("テスト用の部署一覧を取得できない");

    const rows = [profile("U1", 1), profile("U2", 6), profile("U3", 5), profile("U4", null)];
    expect(resolveDepartmentPaths(rows, departments.options, "未所属")?.map(({ departmentPath }) => departmentPath))
      .toEqual(["第一本部", "第二本部 › 支店 › 営業課", "第一本部 › 支店 › 営業課", "未所属"]);
  });

  it("部署一覧に親部署がない場合は、部署一覧の取得失敗とする", async () => {
    const data = [{ id: 3, name: "支店", parent_id: 2, sort_order: 1 }];
    expect(await loadDepartmentList(async () => ok(data, 1), departmentFields)).toEqual({ kind: "error" });
  });

  it("所属先が見つからない行を、未所属として表示しない", () => {
    const rows = [profile("U1", null), profile("U2", 2)];
    expect(resolveDepartmentPaths(rows, [{ key: 1, path: "本部" }], "未所属")).toBeNull();
  });
});

describe("名簿一覧の取得条件", () => {
  it("通常一覧は利用状態が有効な行だけに絞る", () => {
    const query = fakeQuery();
    filterList(query, "normal", fields);
    expect(query.is).toHaveBeenCalledExactlyOnceWith("is_active", true);
    expect(query.or).not.toHaveBeenCalled();
  });

  it("無効ユーザー一覧は停止中と状態行がない行に絞る", () => {
    const query = fakeQuery();
    filterList(query, "invalid", fields);
    expect(query.or).toHaveBeenCalledExactlyOnceWith("is_active.is.false,is_active.is.null");
    expect(query.is).not.toHaveBeenCalled();
  });

  it("部署ツリー順、表示順、表示名、IDの順に昇順とし、未設定を末尾にする", () => {
    const query = fakeQuery();
    sortList(query, fields, "department_sort_key");
    const ascendingNullsLast = { ascending: true, nullsFirst: false };
    expect(query.order.mock.calls).toEqual([
      ["department_sort_key", ascendingNullsLast],
      ["sort_order", ascendingNullsLast],
      ["display_name", ascendingNullsLast],
      ["user_id", ascendingNullsLast],
    ]);
  });
});

describe("名簿一覧の1ページ10件の区切り", () => {
  it("10件は1ページになる", async () => {
    const fetchRange = vi.fn().mockResolvedValue(ok(rows(1, 10), 10));
    expect(await load(1, fetchRange)).toMatchObject({
      kind: "success", page: 1, totalCount: 10, totalPages: 1,
    });
    expect(fetchRange).toHaveBeenCalledExactlyOnceWith(0, 9);
  });

  it("11件の2ページ目は11件目だけを取得する", async () => {
    const fetchRange = vi.fn().mockResolvedValue(ok(rows(11, 1), 11, 206));
    expect(await load(2, fetchRange)).toMatchObject({
      kind: "success", page: 2, totalCount: 11, totalPages: 2, rows: [{ key: "test-user-11" }],
    });
    expect(fetchRange).toHaveBeenCalledExactlyOnceWith(10, 19);
  });

  it("正常な0件を空一覧として扱う", async () => {
    expect(await load(1, vi.fn().mockResolvedValue(ok([], 0)))).toEqual({
      kind: "success", rows: [], page: 1, totalCount: 0, totalPages: 1,
    });
  });

  it("範囲外が416の場合は、件数を確認して最後のページを取得し直す", async () => {
    const fetchRange = vi.fn()
      .mockResolvedValueOnce(failed(416))
      .mockResolvedValueOnce(ok(rows(1, 10), 10));
    const fetchCount = vi.fn().mockResolvedValue({ count: 10, error: null, status: 200 });

    expect(await load(2, fetchRange, "normal", fetchCount)).toMatchObject({ kind: "success", page: 1 });
    expect(fetchRange.mock.calls).toEqual([[10, 19], [0, 9]]);
  });

  it("範囲外が416で0件の場合は、空一覧にする", async () => {
    const fetchCount = vi.fn().mockResolvedValue({ count: 0, error: null, status: 200 });
    expect(await load(2, vi.fn().mockResolvedValue(failed(416)), "normal", fetchCount))
      .toMatchObject({ kind: "success", rows: [], page: 1, totalPages: 1 });
  });

  it("戻れるページがない416は、繰り返さず失敗にする", async () => {
    const fetchRange = vi.fn().mockResolvedValue(failed(416));
    const fetchCount = vi.fn().mockResolvedValue({ count: 5, error: null, status: 200 });
    expect(await load(1, fetchRange, "normal", fetchCount)).toEqual({ kind: "error" });
    expect(fetchRange).toHaveBeenCalledOnce();
  });

  it("正常応答でも要求ページが範囲外なら、最後のページを取得し直す", async () => {
    const fetchRange = vi.fn()
      .mockResolvedValueOnce(ok([], 10))
      .mockResolvedValueOnce(ok(rows(1, 10), 10));
    expect(await load(2, fetchRange)).toMatchObject({ kind: "success", page: 1 });
  });
});

describe("名簿一覧の応答の判定", () => {
  it("未設定の項目と、停止・状態未登録を区別して返す", async () => {
    const data = [row(1, { is_active: false }), row(2, { is_active: null })];
    expect(await load(1, vi.fn().mockResolvedValue(ok(data, 2)), "invalid")).toMatchObject({
      kind: "success",
      rows: [
        { key: "test-user-1", label: null, email: null, order: null, departmentKey: null, active: false },
        { key: "test-user-2", active: null },
      ],
    });
  });

  it("設定済みの値は、表示順0を含めてそのまま返す", async () => {
    const data = [row(1, { display_name: "架空の利用者", email: "user@example.com", sort_order: 0, department_id: 3 })];
    expect(await load(1, vi.fn().mockResolvedValue(ok(data, 1)))).toMatchObject({
      kind: "success",
      rows: [{ label: "架空の利用者", email: "user@example.com", order: 0, departmentKey: 3 }],
    });
  });

  it.each([
    ["normal", row(1, { is_active: false })],
    ["normal", row(1, { is_active: null })],
    ["invalid", row(1, { is_active: true })],
    ["normal", row(1, { user_id: null })],
    ["normal", row(1, { display_name: 1 })],
    ["normal", row(1, { email: undefined })],
    ["normal", row(1, { sort_order: -1 })],
    ["normal", row(1, { sort_order: "1" })],
    ["normal", row(1, { department_id: undefined })],
    ["normal", row(1, { department_id: "3" })],
    ["normal", row(1, { department_id: 0 })],
    ["normal", row(1, { department_id: Number.MAX_SAFE_INTEGER + 1 })],
  ] as const)("%s一覧の対象外の行や形式不正の行を表示しない: %j", async (kind, value) => {
    expect(await load(1, vi.fn().mockResolvedValue(ok([value], 1)), kind)).toEqual({ kind: "error" });
  });

  it.each([
    ["同じIDの行", ok([row(1), row(1)], 2)],
    ["11行の応答", ok(rows(1, 11), 11)],
    ["件数があるのに空", ok([], 1)],
    ["件数0なのに行がある", ok([row(1)], 0)],
    ["配列ではない", ok(null, 0)],
    ["件数がない", { data: [], count: null, error: null, status: 200 }],
  ])("%sを正常な一覧として扱わない", async (_name, response) => {
    expect(await load(1, vi.fn().mockResolvedValue(response))).toEqual({ kind: "error" });
  });

  it.each([
    [401, "auth-error"],
    [403, "error"],
    [500, "error"],
  ])("HTTP %sのAPIエラーを空一覧として扱わない", async (status, kind) => {
    expect(await load(1, vi.fn().mockResolvedValue(failed(status)))).toEqual({ kind });
  });

  it("416後の件数確認が401なら認証切れにする", async () => {
    const fetchCount = vi.fn().mockResolvedValue({ count: null, error: {}, status: 401 });
    expect(await load(2, vi.fn().mockResolvedValue(failed(416)), "normal", fetchCount))
      .toEqual({ kind: "auth-error" });
  });

  it("通信失敗を空一覧として扱わない", async () => {
    expect(await load(1, vi.fn().mockRejectedValue(new Error("network error")))).toEqual({ kind: "error" });
  });
});
