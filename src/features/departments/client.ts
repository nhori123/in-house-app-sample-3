import type { Database } from "../../types/database.types.ts";

// 実DBから生成した型で、一覧の列と保存時に送る値の型をそろえる。
type Department = Database["public"]["Tables"]["departments"]["Row"];
type DepartmentInsert = Database["public"]["Tables"]["departments"]["Insert"];
type DepartmentUpdate = Database["public"]["Tables"]["departments"]["Update"];

// 部署名は100文字まで。表示順の上限は保存先のPostgreSQL integer型に合わせる。
const MAX_NAME_LENGTH = 100;
const MAX_SORT_ORDER = 2_147_483_647;

// 認証後のHTMLから受け取る列名と、画面内で使う項目の対応を定義する。
export type ListFields = {
  key: keyof Pick<Department, "id">;
  label: keyof Pick<Department, "name">;
  parentKey: keyof Pick<Department, "parent_id">;
  order: keyof Pick<Department, "sort_order">;
};

// 一覧の1行を表す。子部署を持つ行にはTabulatorに渡す子の配列を付ける。
export type DepartmentNode = {
  key: number;
  label: string;
  order: number;
  parentKey: number | null;
  children?: DepartmentNode[];
};

// HTTPステータスと件数に加え、返却データの実際の形を確認する。
type DepartmentPage = {
  data: unknown;
  count: number | null;
  error: unknown;
  status: number;
};
type SaveResponse = Omit<DepartmentPage, "count">;
type SaveFailure = "rejected" | "unknown" | "auth-error";

// 正常な空一覧と取得失敗を区別し、認証切れではログイン画面へ案内できるようにする。
type DepartmentList =
  | { kind: "success"; roots: DepartmentNode[]; options: { key: number; path: string }[] }
  | { kind: "error" | "auth-error" };

export type DepartmentInput = { label: string; parentKey: string; order: string };
type InvalidFields = { label: boolean; parentKey: boolean; order: boolean };
// 保存の成否を画面へ返す。更新では入力値に変更がない場合も区別する。
type SaveResult =
  | { kind: "confirmed"; key: number }
  | { kind: "invalid"; fields: InvalidFields }
  | { kind: SaveFailure };
type UpdateResult = SaveResult | { kind: "unchanged" };

// 入力欄ごとに検証する。部署名の前後に空白があれば入力エラーとして返す。
export function validateDepartmentInput(input: DepartmentInput) {
  // 補助漢字などをJavaScriptの文字列長で2文字と数えないよう、コードポイント数を使う。
  const labelLength = Array.from(input.label).length;
  const order = Number(input.order);
  // 親部署の未選択は最上位を表し、DBのNULLに対応する。
  const parentKey = input.parentKey === "" ? null : Number(input.parentKey);
  const invalid: InvalidFields = {
    label: labelLength < 1 || labelLength > MAX_NAME_LENGTH || input.label.trim() !== input.label,
    order: !/^\d+$/.test(input.order) || !Number.isInteger(order) || order > MAX_SORT_ORDER,
    parentKey: parentKey !== null && (!/^\d+$/.test(input.parentKey) || !isDepartmentKey(parentKey)),
  };

  return { invalid, label: input.label, parentKey, order };
}

// 自動採番のIDは、ブラウザーで正確に扱える正の整数として確認する。
function isDepartmentKey(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// セッションの問題、APIによる拒否、保存結果が確定できない応答を区別する。
function getSaveFailure({ error, status }: SaveResponse, expectedStatus: number): SaveFailure | null {
  if (status === 401) return "auth-error";
  if (error && status >= 400 && status < 500 && status !== 408) return "rejected";
  return error || status !== expectedStatus ? "unknown" : null;
}

// 返却行がちょうど1件のとき、その行の有効なIDを返す。
function getReturnedKey(data: unknown, field: ListFields["key"]): number | null {
  if (!Array.isArray(data) || data.length !== 1) return null;
  const key: unknown = data[0]?.[field];
  return isDepartmentKey(key) ? key : null;
}

// 入力が有効な場合だけ追加要求を1回送る。自動採番のIDは送信項目に含めない。
export async function createDepartment(
  input: DepartmentInput,
  fields: ListFields,
  existingKeys: ReadonlySet<number>,
  insert: (payload: DepartmentInsert) => PromiseLike<SaveResponse>,
): Promise<SaveResult> {
  const { invalid, label, parentKey, order } = validateDepartmentInput(input);
  if (invalid.label || invalid.order || invalid.parentKey) {
    return { kind: "invalid", fields: invalid };
  }

  try {
    const response = await insert({
      [fields.label]: label,
      [fields.parentKey]: parentKey,
      [fields.order]: order,
    });

    const failure = getSaveFailure(response, 201);
    if (failure) return { kind: failure };

    // 201で1行返っても、そのIDが一覧にある場合は新しい行の追加を確認できない。
    const key = getReturnedKey(response.data, fields.key);
    return key !== null && !existingKeys.has(key)
      ? { kind: "confirmed", key }
      : { kind: "unknown" };
  } catch {
    // 応答が失われてもDBで追加された可能性があるため、ここでは再送信しない。
    return { kind: "unknown" };
  }
}

type DepartmentMutationQuery = {
  eq: (field: ListFields["key"], key: number) => {
    select: (field: ListFields["key"]) => PromiseLike<SaveResponse>;
  };
};

// 選択したIDで1行に限定し、変更があった項目だけを更新する。
export async function updateDepartment(
  selected: DepartmentNode,
  input: DepartmentInput,
  fields: ListFields,
  update: (payload: DepartmentUpdate) => DepartmentMutationQuery,
): Promise<UpdateResult> {
  const { invalid, label, parentKey, order } = validateDepartmentInput(input);
  if (invalid.label || invalid.order || invalid.parentKey) {
    return { kind: "invalid", fields: invalid };
  }

  const changes: DepartmentUpdate = {};
  if (label !== selected.label) changes[fields.label] = label;
  if (parentKey !== selected.parentKey) changes[fields.parentKey] = parentKey;
  if (order !== selected.order) changes[fields.order] = order;
  if (Object.keys(changes).length === 0) return { kind: "unchanged" };

  try {
    const response = await update(changes).eq(fields.key, selected.key).select(fields.key);
    const failure = getSaveFailure(response, 200);
    if (failure) return { kind: failure };

    // 同名部署もIDで区別する。対象IDの1行が返った場合だけ更新を確認できる。
    const key = getReturnedKey(response.data, fields.key);
    return key === selected.key ? { kind: "confirmed", key } : { kind: "unknown" };
  } catch {
    // 応答が失われた場合は一覧を再取得して確認できるよう、結果不明として返す。
    return { kind: "unknown" };
  }
}

type DeleteResult =
  | { kind: "confirmed"; key: number }
  | { kind: "cancelled" | SaveFailure };

// 明示確認後に、選択した部署の主キーだけを指定して削除する。
export async function deleteDepartment(
  key: number,
  confirmed: boolean,
  field: ListFields["key"],
  remove: () => DepartmentMutationQuery,
): Promise<DeleteResult> {
  if (!confirmed) return { kind: "cancelled" };

  try {
    const response = await remove().eq(field, key).select(field);
    const failure = getSaveFailure(response, 200);
    if (failure) return { kind: failure };

    // 空応答や別IDの応答では削除済みと断定せず、一覧の再読込を求める。
    return getReturnedKey(response.data, field) === key
      ? { kind: "confirmed", key }
      : { kind: "unknown" };
  } catch {
    return { kind: "unknown" };
  }
}

// Data APIの1行を検証し、画面用の項目名にそろえてからツリーに渡す。
function readRow(value: unknown, fields: ListFields): DepartmentNode | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const key = record[fields.key];
  const label = record[fields.label];
  const parentKey = record[fields.parentKey];
  const order = record[fields.order];

  if (
    typeof key !== "number" || !Number.isSafeInteger(key) ||
    typeof label !== "string" ||
    (parentKey !== null && (typeof parentKey !== "number" || !Number.isSafeInteger(parentKey))) ||
    typeof order !== "number" || !Number.isInteger(order) || order < 0
  ) {
    return null;
  }

  return { key, label, order, parentKey };
}

// APIの取得上限に合わせて分けて読み込み、全件そろってから親子をつなぐ。
export async function loadDepartmentList(
  fetchPage: (offset: number) => PromiseLike<DepartmentPage>,
  fields: ListFields,
): Promise<DepartmentList> {
  const nodes = new Map<number, DepartmentNode>();
  let total: number | undefined;

  try {
    do {
      const { data, count, error, status } = await fetchPage(nodes.size);
      if (status === 401) return { kind: "auth-error" };
      // 件数が途中で変わる場合や、残り件数があるのに空応答の場合は一覧を確定しない。
      if (
        error ||
        !Array.isArray(data) ||
        count === null || !Number.isSafeInteger(count) ||
        (total !== undefined && count !== total) ||
        nodes.size + data.length > count ||
        (data.length === 0 && nodes.size < count)
      ) {
        return { kind: "error" };
      }

      total = count;
      for (const row of data) {
        const node = readRow(row, fields);
        if (!node || nodes.has(node.key)) return { kind: "error" };
        nodes.set(node.key, node);
      }
    } while (nodes.size < total);
  } catch {
    return { kind: "error" };
  }

  const roots: DepartmentNode[] = [];
  // 同じ親を持つ部署は表示順の昇順に並べ、同じ表示順ではIDの昇順にする。
  const ordered = [...nodes.values()].sort((a, b) => a.order - b.order || a.key - b.key);
  for (const node of ordered) {
    if (node.parentKey === null) {
      roots.push(node);
    } else {
      const parent = nodes.get(node.parentKey);
      if (!parent) return { kind: "error" };
      (parent.children ??= []).push(node);
    }
  }

  // 同名部署を見分けられるよう、親部署の候補に最上位からの所属経路を付ける。
  const options: { key: number; path: string }[] = [];
  function visit(branch: DepartmentNode[], ancestors: string[]) {
    for (const { key, label, children } of branch) {
      const path = [...ancestors, label];
      options.push({ key, path: path.join(" › ") });
      if (children) visit(children, path);
    }
  }
  visit(roots, []);
  // 親が1件のため、最上位から到達できないノードがあれば循環がある。
  if (options.length !== nodes.size) return { kind: "error" };

  return { kind: "success", roots, options };
}
