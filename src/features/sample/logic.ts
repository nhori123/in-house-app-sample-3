// 注意：「前後の空白を除いて1〜200文字（Unicodeコードポイント数）」というこのルールは、
// CSV一括追加の関数 supabase/functions/sample-import/csv-validation.ts にも同じ内容で書いてある
// （関数フォルダー外のファイルは配備時に取り込めるか未確認のため、共通化していない）。
// ルールを変えるときは、必ず両方を同時に直すこと。
const SAMPLE_CONTENT_MAX_CODE_POINTS = 200;

export type SampleContentValidation = {
  normalizedContent: string;
  isValid: boolean;
};

export type SampleDisplayRow = Record<string, number | string>;

export type SampleUpdateResponseDecision =
  | { outcome: "confirmed"; row: SampleDisplayRow }
  | { outcome: "save-error" }
  | { outcome: "result-unknown" };

// 入力の前後空白を除き、Sampleで保存できる文字数か判定する。
export function validateSampleContent(value: string): SampleContentValidation {
  const normalizedContent = value.trim();
  const contentLength = Array.from(normalizedContent).length;

  return {
    normalizedContent,
    isValid:
      contentLength >= 1 && contentLength <= SAMPLE_CONTENT_MAX_CODE_POINTS,
  };
}

// 正規化・検証済みの入力が編集開始時の値と同じか判定する。
export function isSampleContentUnchanged(
  normalizedContent: string,
  originalContent: string,
): boolean {
  return normalizedContent === originalContent;
}

// Data APIから返った値が、指定されたID列と内容列を持つSampleの1行か確認する。
export function isSampleDisplayRow(
  value: unknown,
  idField: string,
  contentField: string,
): value is SampleDisplayRow {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const row = value as Record<string, unknown>;
  return typeof row[idField] === "number" && typeof row[contentField] === "string";
}

// 1件のINSERTに対し、表示に必要な正しい形式の1行だけが返ったか確認する。
export function isConfirmedSampleInsertResponse(
  value: unknown,
  idField: string,
  contentField: string,
): value is [SampleDisplayRow] {
  return (
    Array.isArray(value) &&
    value.length === 1 &&
    isSampleDisplayRow(value[0], idField, contentField)
  );
}

// UPDATE返却を、確認済み・パネルを残す保存エラー・結果不明に分類する。
export function classifySampleUpdateResponse(
  value: unknown,
  recordId: number,
  idField: string,
  contentField: string,
): SampleUpdateResponseDecision {
  if (!Array.isArray(value) || value.length !== 1) {
    return { outcome: "save-error" };
  }

  const row = value[0];
  if (
    !isSampleDisplayRow(row, idField, contentField) ||
    row[idField] !== recordId
  ) {
    return { outcome: "result-unknown" };
  }

  return { outcome: "confirmed", row };
}
