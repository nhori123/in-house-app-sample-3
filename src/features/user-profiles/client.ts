// 名簿の取得条件、入力の判定、Data APIの応答の判定をまとめる。画面の操作は呼び出し元が担当する。
import type { Database } from "../../types/database.types.ts";

type UserProfileUpdate = Database["public"]["Tables"]["user_profiles"]["Update"];
type UserAccessUpdate = Database["public"]["Tables"]["user_access"]["Update"];

export type AccessStateFields = { key: "user_id"; active: "is_active" };
export type AccessStateTarget = { key: string; active: boolean };

// 表示名は100文字まで。表示順の上限は保存先のPostgreSQL integer型に合わせる。
const MAX_LABEL_LENGTH = 100;
const MAX_SORT_ORDER = 2_147_483_647;

// "normal"は利用状態が有効な行、"invalid"は停止中の行と利用状態の行がない行を表す。
export type ListKind = "normal" | "invalid";

// 認証後のHTMLから受け取る列名と、画面内で使う項目の対応を定義する。
export type ListFields = {
  key: string;
  label: string;
  email: string;
  order: string;
  departmentKey: string;
  active: string;
};

// 一覧の1行を表す。activeのnullは、利用状態の行がないことを表す。
export type UserProfileRow = {
  key: string;
  label: string | null;
  email: string | null;
  order: number | null;
  departmentKey: number | null;
  active: boolean | null;
};

export type UserProfileWithDepartment = UserProfileRow & { departmentPath: string };

// 本人IDと利用状態が確認できる他の利用者だけを操作対象にする。
export function canChangeAccessState(
  userId: string | undefined,
  row: UserProfileRow | undefined,
): row is UserProfileRow & AccessStateTarget {
  return Boolean(userId && row && row.key !== userId && typeof row.active === "boolean");
}

export function getAccessStateTargetLabel(row: UserProfileRow): string {
  return row.label?.trim() || row.email?.trim() || row.key;
}

// 部署一覧の経路を所属IDで照合する。未所属と、所属先が見つからない応答を区別する。
export function resolveDepartmentPaths(
  rows: readonly UserProfileRow[],
  options: readonly { key: number; path: string }[],
  unassignedLabel: string,
): UserProfileWithDepartment[] | null {
  const paths = new Map(options.map(({ key, path }) => [key, path]));
  const resolved: UserProfileWithDepartment[] = [];
  for (const row of rows) {
    const departmentPath = row.departmentKey === null ? unassignedLabel : paths.get(row.departmentKey);
    if (departmentPath === undefined) return null;
    resolved.push({ ...row, departmentPath });
  }
  return resolved;
}

type ListQuery<Query> = {
  is: (field: string, value: boolean) => Query;
  or: (filters: string) => Query;
  order: (field: string, options: { ascending: boolean; nullsFirst: boolean }) => Query;
};

// 取得する時点で一覧の対象を絞る。ページ分けの件数も、この条件に合う行だけを数える。
export function filterList<Query extends ListQuery<Query>>(
  query: Query,
  kind: ListKind,
  fields: ListFields,
): Query {
  return kind === "normal"
    ? query.is(fields.active, true)
    : query.or(`${fields.active}.is.false,${fields.active}.is.null`);
}

// 部署ツリー順でまとめ、未所属は末尾に置く。部署内は表示順、表示名、IDの順に並べる。
export function sortList<Query extends ListQuery<Query>>(
  query: Query,
  fields: ListFields,
  departmentSortField: string,
): Query {
  return query
    .order(departmentSortField, { ascending: true, nullsFirst: false })
    .order(fields.order, { ascending: true, nullsFirst: false })
    .order(fields.label, { ascending: true, nullsFirst: false })
    .order(fields.key, { ascending: true, nullsFirst: false });
}

type PageResponse = {
  data: unknown;
  count: number | null;
  error: unknown;
  status: number;
};
type CountResponse = Omit<PageResponse, "data">;

export type UserProfilePage =
  | { kind: "success"; rows: UserProfileRow[]; page: number; totalCount: number; totalPages: number }
  | { kind: "error" | "auth-error" };

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableOrder(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isInteger(value) && value >= 0);
}

function isNullableDepartmentKey(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value > 0);
}

// Data APIの1行を検証する。開いている一覧の対象ではない行は受け付けない。
function readRow(value: unknown, kind: ListKind, fields: ListFields): UserProfileRow | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const key = record[fields.key];
  const label = record[fields.label];
  const email = record[fields.email];
  const order = record[fields.order];
  const departmentKey = record[fields.departmentKey];
  const active = record[fields.active];

  if (
    typeof key !== "string" || key === "" ||
    !isNullableString(label) ||
    !isNullableString(email) ||
    !isNullableOrder(order) ||
    !isNullableDepartmentKey(departmentKey) ||
    !(kind === "normal" ? active === true : active === false || active === null)
  ) {
    return null;
  }

  return { key, label, email, order, departmentKey, active: active as boolean | null };
}

function isCount(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value >= 0;
}

// 指定ページの範囲だけを取得する。ページがなくなった場合は、最後のページを取得し直す。
export async function loadUserProfilePage(
  requestedPage: number,
  pageSize: number,
  kind: ListKind,
  fields: ListFields,
  fetchRange: (from: number, to: number) => PromiseLike<PageResponse>,
  fetchCount: () => PromiseLike<CountResponse>,
): Promise<UserProfilePage> {
  let page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;

  try {
    while (true) {
      const from = (page - 1) * pageSize;
      const { data, count, error, status } = await fetchRange(from, from + pageSize - 1);
      if (status === 401) return { kind: "auth-error" };

      if (error) {
        // 416は要求した範囲に行がないことを表すため、件数を確認し直す。
        if (status !== 416) return { kind: "error" };

        const result = await fetchCount();
        if (result.status === 401) return { kind: "auth-error" };
        if (result.error || !isCount(result.count)) return { kind: "error" };
        if (result.count === 0) {
          return { kind: "success", rows: [], page: 1, totalCount: 0, totalPages: 1 };
        }

        const lastPage = Math.ceil(result.count / pageSize);
        // 前のページへ戻れない場合は、同じ要求を繰り返さない。
        if (page <= lastPage) return { kind: "error" };
        page = lastPage;
        continue;
      }

      if (!isCount(count) || !Array.isArray(data) || data.length > pageSize) {
        return { kind: "error" };
      }

      const totalPages = Math.max(1, Math.ceil(count / pageSize));
      if (page > totalPages) {
        page = totalPages;
        continue;
      }

      const rows: UserProfileRow[] = [];
      for (const value of data) {
        const row = readRow(value, kind, fields);
        if (!row || rows.some(({ key }) => key === row.key)) return { kind: "error" };
        rows.push(row);
      }
      // 件数と行の有無が食い違う応答は、正常な一覧として扱わない。
      if ((rows.length === 0) !== (count === 0)) return { kind: "error" };

      return { kind: "success", rows, page, totalCount: count, totalPages };
    }
  } catch {
    return { kind: "error" };
  }
}

// 入力欄の値。orderBadInputは、数値の入力欄に数値と解釈できない文字があることを表す。
export type UserProfileInput = { label: string; order: string; orderBadInput: boolean; department: string | null };
type InvalidFields = { label: boolean; order: boolean; department: boolean };

// 表示名は前後の空白を除いて判定する。表示名と表示順の空欄は、未設定（NULL）として扱う。
export function validateUserProfileInput(input: UserProfileInput, departments: ReadonlyMap<number, string>) {
  const label = input.label.trim();
  const order = input.order === "" ? null : Number(input.order);
  // 空文字は「未所属」の選択値。選択なし（null）や取得した候補にない値はエラーとする。
  const departmentKey = input.department === "" ? null : Number(input.department);
  const invalid: InvalidFields = {
    // 補助漢字などを2文字と数えないよう、コードポイント数を使う。
    label: Array.from(label).length > MAX_LABEL_LENGTH,
    // 解釈できない入力は値が空になるため、空欄（未設定）と区別する。
    order: input.orderBadInput ||
      (order !== null && (!/^\d+$/.test(input.order) || order > MAX_SORT_ORDER)),
    department: input.department === null || (departmentKey !== null &&
      (!isNullableDepartmentKey(departmentKey) || String(departmentKey) !== input.department ||
        !departments.has(departmentKey))),
  };

  return { invalid, label: label === "" ? null : label, order, departmentKey };
}

type SaveResponse = Omit<PageResponse, "count">;

type AccessStateResult = { kind: "confirmed" | "rejected" | "auth-error" | "unknown" };
type AccessStateQuery = {
  eq: (field: string, value: string | boolean) => AccessStateQuery;
  select: (columns: string) => PromiseLike<SaveResponse>;
};

export async function updateAccessState(
  target: AccessStateTarget,
  fields: AccessStateFields,
  update: (payload: UserAccessUpdate) => AccessStateQuery,
): Promise<AccessStateResult> {
  const nextActive = !target.active;
  try {
    const { data, error, status } = await update({ [fields.active]: nextActive })
      .eq(fields.key, target.key)
      .eq(fields.active, target.active)
      .select([fields.key, fields.active].join(","));

    if (status === 401) return { kind: "auth-error" };
    if (error && status >= 400 && status < 500 && status !== 408) return { kind: "rejected" };
    if (error || status !== 200 || !Array.isArray(data)) return { kind: "unknown" };
    if (data.length === 0) return { kind: "rejected" };
    if (data.length !== 1) return { kind: "unknown" };

    const record = data[0];
    return record?.[fields.key] === target.key && record?.[fields.active] === nextActive
      ? { kind: "confirmed" }
      : { kind: "unknown" };
  } catch {
    return { kind: "unknown" };
  }
}

// 保存後の行を書き換えるため、保存できる項目と対象IDを返す。
export type SavedUserProfile = Pick<UserProfileRow, "key" | "label" | "order" | "departmentKey">;

export type UpdateResult =
  | { kind: "confirmed"; row: SavedUserProfile }
  | { kind: "invalid"; fields: InvalidFields }
  | { kind: "unchanged" | "rejected" | "department-unavailable" | "auth-error" | "unknown" };

type UpdateQuery = {
  eq: (field: string, key: string) => {
    select: (columns: string) => PromiseLike<SaveResponse>;
  };
};

// 選択したIDの1行に限定し、表示名・表示順・所属のうち変更された列だけを更新する。
export async function updateUserProfile(
  selected: SavedUserProfile,
  input: UserProfileInput,
  fields: Pick<ListFields, keyof SavedUserProfile>,
  departments: ReadonlyMap<number, string>,
  update: (payload: UserProfileUpdate) => UpdateQuery,
): Promise<UpdateResult> {
  const { invalid, label, order, departmentKey } = validateUserProfileInput(input, departments);
  if (invalid.label || invalid.order || invalid.department) return { kind: "invalid", fields: invalid };

  const changes: Record<string, string | number | null> = {};
  if (label !== selected.label) changes[fields.label] = label;
  if (order !== selected.order) changes[fields.order] = order;
  if (departmentKey !== selected.departmentKey) changes[fields.departmentKey] = departmentKey;
  if (Object.keys(changes).length === 0) return { kind: "unchanged" };

  try {
    const { data, error, status } = await update(changes as UserProfileUpdate)
      .eq(fields.key, selected.key)
      .select([fields.key, fields.label, fields.order, fields.departmentKey].join(","));

    if (status === 401) return { kind: "auth-error" };
    if (status === 409 && error && typeof error === "object" && "code" in error && error.code === "23503") {
      return { kind: "department-unavailable" };
    }
    if (error && status >= 400 && status < 500 && status !== 408) return { kind: "rejected" };
    // 通信の失敗やサーバーのエラーでは、DBが更新されたかを判断できない。
    if (error || status !== 200) return { kind: "unknown" };

    // 対象が0件の場合（利用停止後など）は、保存できなかったものとして扱う。
    if (!Array.isArray(data) || data.length !== 1) return { kind: "rejected" };

    const record = (data[0] ?? {}) as Record<string, unknown>;
    const savedLabel = record[fields.label];
    const savedOrder = record[fields.order];
    const savedDepartmentKey = record[fields.departmentKey];
    if (
      record[fields.key] !== selected.key ||
      !isNullableString(savedLabel) ||
      !isNullableOrder(savedOrder) ||
      !isNullableDepartmentKey(savedDepartmentKey)
    ) {
      return { kind: "unknown" };
    }

    return {
      kind: "confirmed",
      row: { key: selected.key, label: savedLabel, order: savedOrder, departmentKey: savedDepartmentKey },
    };
  } catch {
    // 応答が失われてもDBで更新された可能性があるため、再送信しない。
    return { kind: "unknown" };
  }
}
