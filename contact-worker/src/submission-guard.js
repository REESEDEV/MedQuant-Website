const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;

export class SubmissionGuard {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch(request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/reserve") {
      return Response.json({ error: "not_found" }, { status: 404 });
    }

    let payload;
    try {
      payload = await request.json();
    } catch {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }

    if (
      typeof payload?.submissionId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.submissionId)
    ) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }

    const now = Date.now();
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      const state = (await this.ctx.storage.get("state")) ?? {
        timestamps: [],
        replayKeys: [],
      };
      const timestamps = state.timestamps.filter(
        (timestamp) => Number.isSafeInteger(timestamp) && timestamp > now - RATE_WINDOW_MS && timestamp <= now,
      );
      const replayKeys = state.replayKeys.filter(
        (entry) =>
          typeof entry?.key === "string" &&
          Number.isSafeInteger(entry.timestamp) &&
          entry.timestamp > now - REPLAY_WINDOW_MS &&
          entry.timestamp <= now,
      );

      if (replayKeys.some((entry) => entry.key === payload.submissionId)) {
        return { status: 409, error: "duplicate_submission" };
      }

      if (timestamps.length >= RATE_LIMIT) {
        const retryAfter = Math.max(1, Math.ceil((timestamps[0] + RATE_WINDOW_MS - now) / 1000));
        await this.ctx.storage.put("state", { timestamps, replayKeys });
        return { status: 429, error: "rate_limited", retryAfter };
      }

      timestamps.push(now);
      replayKeys.push({ key: payload.submissionId, timestamp: now });
      await this.ctx.storage.put("state", { timestamps, replayKeys });
      return { status: 200 };
    });

    const headers = result.retryAfter ? { "Retry-After": String(result.retryAfter) } : undefined;
    return Response.json(
      result.status === 200 ? { reserved: true } : { error: result.error },
      { status: result.status, headers },
    );
  }
}
