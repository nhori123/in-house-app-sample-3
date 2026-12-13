import { describe, expect, it } from "vitest";

import {
  CSV_MAX_BODY_BYTES,
  readBodyWithLimit,
} from "../../../supabase/functions/sample-import/body-reader.ts";

// 指定したチャンクを順に流すストリームを作る。読み込み済みの数と取消の有無を記録する。
function streamOf(chunks: Uint8Array[]) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[state.pulled];
      if (chunk === undefined) {
        controller.close();
        return;
      }
      state.pulled += 1;
      controller.enqueue(chunk);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

describe("CSV_MAX_BODY_BYTES", () => {
  it("100 KiB（102,400バイト）である", () => {
    expect(CSV_MAX_BODY_BYTES).toBe(102_400);
  });
});

describe("readBodyWithLimit", () => {
  it("本文なしは空のバイト列として扱う", async () => {
    expect(await readBodyWithLimit(null, 10)).toEqual({
      kind: "ok",
      bytes: new Uint8Array(0),
    });
  });

  it("複数チャンクを順に連結して返す", async () => {
    const { stream } = streamOf([new Uint8Array([1, 2]), new Uint8Array([3])]);
    expect(await readBodyWithLimit(stream, 10)).toEqual({
      kind: "ok",
      bytes: new Uint8Array([1, 2, 3]),
    });
  });

  it("上限ちょうどは許容する", async () => {
    const { stream } = streamOf([new Uint8Array(4), new Uint8Array(6)]);
    const result = await readBodyWithLimit(stream, 10);
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.bytes.byteLength).toBe(10);
    }
  });

  it("上限を1バイト超えたら超過とし、読み込みを打ち切る", async () => {
    const { stream, state } = streamOf([
      new Uint8Array(4),
      new Uint8Array(7),
      new Uint8Array(100),
    ]);
    expect(await readBodyWithLimit(stream, 10)).toEqual({ kind: "too-large" });
    expect(state.cancelled).toBe(true);
    // 3つ目のチャンクは読み込まない。
    expect(state.pulled).toBeLessThanOrEqual(2);
  });

  it("1つのチャンクだけで上限を超える場合も超過とする", async () => {
    const { stream, state } = streamOf([new Uint8Array(11)]);
    expect(await readBodyWithLimit(stream, 10)).toEqual({ kind: "too-large" });
    expect(state.cancelled).toBe(true);
  });
});
