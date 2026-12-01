import { describe, expect, it } from "vitest";
import { toBase64Url } from "../../src/core/crypto.ts";
import { buildMetaSignedRequest, parseMetaSignedRequest } from "../../src/worker/accounts.ts";

const SECRET = "test-meta-app-secret";
const payload = { algorithm: "HMAC-SHA256", issued_at: 1291836800, expires: 1291840400, user_id: "218471" };

describe("Meta signed_request verification", () => {
  it("accepts a correctly signed request and returns the user id", async () => {
    const sr = await buildMetaSignedRequest(payload, SECRET);
    const res = await parseMetaSignedRequest(sr, SECRET);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.payload.user_id).toBe("218471");
  });

  it("accepts numeric user ids and padded standard base64 signatures", async () => {
    const sr = await buildMetaSignedRequest({ ...payload, user_id: 218471 }, SECRET);
    const [sig, body] = sr.split(".");
    const padded = sig!.replace(/-/g, "+").replace(/_/g, "/") + "=";
    const res = await parseMetaSignedRequest(`${padded}.${body}`, SECRET);
    expect(res).toMatchObject({ ok: true, payload: { user_id: "218471" } });
  });

  it("rejects a request signed with a different secret", async () => {
    const sr = await buildMetaSignedRequest(payload, "someone-else");
    expect(await parseMetaSignedRequest(sr, SECRET)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a tampered payload", async () => {
    const sr = await buildMetaSignedRequest(payload, SECRET);
    const [sig] = sr.split(".");
    const forged = toBase64Url(new TextEncoder().encode(JSON.stringify({ ...payload, user_id: "999" })));
    expect(await parseMetaSignedRequest(`${sig}.${forged}`, SECRET)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects malformed input", async () => {
    for (const bad of [undefined, null, "", "nodot", ".onlypayload", "onlysig.", "a b.c d", "abc.%%%"]) {
      const res = await parseMetaSignedRequest(bad as string | null | undefined, SECRET);
      expect(res).toEqual({ ok: false, reason: "malformed" });
    }
    // Valid base64url that is not JSON.
    const notJson = toBase64Url(new TextEncoder().encode("not json"));
    expect(await parseMetaSignedRequest(`abc.${notJson}`, SECRET)).toEqual({ ok: false, reason: "malformed" });
  });

  it("rejects an unsupported algorithm and a missing user id even when signed", async () => {
    const wrongAlg = await buildMetaSignedRequest({ ...payload, algorithm: "HMAC-SHA1" }, SECRET);
    expect(await parseMetaSignedRequest(wrongAlg, SECRET)).toEqual({ ok: false, reason: "unsupported_algorithm" });
    const noUser = await buildMetaSignedRequest({ algorithm: "HMAC-SHA256" }, SECRET);
    expect(await parseMetaSignedRequest(noUser, SECRET)).toEqual({ ok: false, reason: "missing_user" });
  });
});
