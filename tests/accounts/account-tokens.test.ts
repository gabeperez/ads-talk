import { describe, expect, it } from "vitest";
import {
  clearLoginFailures,
  consumeAccountToken,
  getLoginFailureCount,
  issueAccountToken,
  LOGIN_FAILURE_WINDOW_MS,
  PASSWORD_RESET_TTL_MS,
  recordLoginFailure,
} from "../../src/worker/accounts.ts";
import { createD1Shim } from "./d1-shim.ts";

function setup() {
  const { d1, raw } = createD1Shim();
  raw.prepare(`INSERT INTO users (id, email, password_hash, display_name) VALUES ('usr_1', 'a@example.com', 'x', 'A')`).run();
  return { d1, raw };
}

describe("password reset tokens", () => {
  it("are single use", async () => {
    const { d1 } = setup();
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const token = await issueAccountToken(d1, "usr_1", "password_reset", PASSWORD_RESET_TTL_MS, t0);
    expect(await consumeAccountToken(d1, token, "password_reset", t0 + 1000)).toBe("usr_1");
    expect(await consumeAccountToken(d1, token, "password_reset", t0 + 2000)).toBeNull();
  });

  it("expire after 30 minutes", async () => {
    const { d1 } = setup();
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const token = await issueAccountToken(d1, "usr_1", "password_reset", PASSWORD_RESET_TTL_MS, t0);
    expect(await consumeAccountToken(d1, token, "password_reset", t0 + PASSWORD_RESET_TTL_MS + 1)).toBeNull();
  });

  it("are stored only as a hash and cannot be used for another purpose", async () => {
    const { d1, raw } = setup();
    const token = await issueAccountToken(d1, "usr_1", "password_reset", PASSWORD_RESET_TTL_MS);
    const rows = raw.prepare(`SELECT token_hash FROM account_tokens`).all() as Array<{ token_hash: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).not.toBe(token);
    expect(await consumeAccountToken(d1, token, "email_verify")).toBeNull();
    expect(await consumeAccountToken(d1, "not-a-real-token-value", "password_reset")).toBeNull();
  });

  it("invalidate the previous unused link when a new one is issued", async () => {
    const { d1 } = setup();
    const first = await issueAccountToken(d1, "usr_1", "password_reset", PASSWORD_RESET_TTL_MS);
    const second = await issueAccountToken(d1, "usr_1", "password_reset", PASSWORD_RESET_TTL_MS);
    expect(await consumeAccountToken(d1, first, "password_reset")).toBeNull();
    expect(await consumeAccountToken(d1, second, "password_reset")).toBe("usr_1");
  });
});

describe("login failure counter", () => {
  it("counts failures inside the window and resets after it or on clear", async () => {
    const { d1 } = setup();
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    for (let i = 0; i < 3; i++) await recordLoginFailure(d1, "a@example.com", t0 + i * 1000);
    expect(await getLoginFailureCount(d1, "a@example.com", t0 + 5000)).toBe(3);
    expect(await getLoginFailureCount(d1, "a@example.com", t0 + LOGIN_FAILURE_WINDOW_MS + 5000)).toBe(0);

    await recordLoginFailure(d1, "a@example.com", t0 + LOGIN_FAILURE_WINDOW_MS + 5000);
    expect(await getLoginFailureCount(d1, "a@example.com", t0 + LOGIN_FAILURE_WINDOW_MS + 6000)).toBe(1);

    await clearLoginFailures(d1, "a@example.com");
    expect(await getLoginFailureCount(d1, "a@example.com", t0 + LOGIN_FAILURE_WINDOW_MS + 7000)).toBe(0);
  });
});
