// リクエスト本文を、上限を超えない範囲だけ読み込む。
// 上限を超えた時点で読み込みを打ち切り、超過分のデータを受け取り続けない。

// CSV全体の上限。100 KiB（102,400バイト）ちょうどは許容し、1バイト超過で超過扱いにする。
export const CSV_MAX_BODY_BYTES = 102_400;

export type ReadBodyResult =
  | { kind: "ok"; bytes: Uint8Array }
  | { kind: "too-large" };

export async function readBodyWithLimit(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<ReadBodyResult> {
  if (body === null) {
    return { kind: "ok", bytes: new Uint8Array(0) };
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      return { kind: "too-large" };
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: "ok", bytes };
}
