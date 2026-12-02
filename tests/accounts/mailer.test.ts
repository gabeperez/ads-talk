import { describe, expect, it, vi } from "vitest";
import {
  escapeHtml,
  inviteEmail,
  isMailerConfigured,
  parseFromAddress,
  passwordResetEmail,
  sendMail,
} from "../../src/worker/mailer.ts";

const msg = passwordResetEmail("user@example.com", "https://ads.example/api/auth/link/reset?token=abc");

describe("mailer", () => {
  it("degrades without a binding and never throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const res = await sendMail({ EMAIL_FROM: "Ads Talk <noreply@example.com>" }, msg);
    expect(res).toEqual({ sent: false, reason: "EMAIL binding is not configured" });
    expect(isMailerConfigured({ EMAIL_FROM: "noreply@example.com" })).toBe(false);
    warn.mockRestore();
  });

  it("degrades without a sender address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const send = vi.fn();
    const res = await sendMail({ EMAIL: { send } as unknown as SendEmail, EMAIL_FROM: "" }, msg);
    expect(res).toEqual({ sent: false, reason: "EMAIL_FROM is not set" });
    expect(send).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("returns the Email Service error code instead of throwing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const send = vi.fn(async () => {
      throw Object.assign(new Error("domain not onboarded"), { code: "E_SENDER_DOMAIN_NOT_AVAILABLE" });
    });
    const res = await sendMail({ EMAIL: { send } as unknown as SendEmail, EMAIL_FROM: "noreply@example.com" }, msg);
    expect(res).toEqual({ sent: false, reason: "E_SENDER_DOMAIN_NOT_AVAILABLE" });
    error.mockRestore();
  });

  it("sends a structured message when configured", async () => {
    const send = vi.fn(async () => ({ messageId: "m_1" }));
    const env = { EMAIL: { send } as unknown as SendEmail, EMAIL_FROM: "Ads Talk <noreply@example.com>" };
    expect(isMailerConfigured(env)).toBe(true);
    expect(await sendMail(env, msg)).toEqual({ sent: true, messageId: "m_1" });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { email: "noreply@example.com", name: "Ads Talk" },
        to: "user@example.com",
        subject: msg.subject,
        text: expect.stringContaining("30 minutes"),
        html: expect.stringContaining("<a href="),
      }),
    );
  });

  it("parses sender formats and escapes template input", () => {
    expect(parseFromAddress("noreply@example.com")).toEqual({ email: "noreply@example.com", name: "Ads Talk" });
    expect(parseFromAddress('"Ads Talk" <hi@example.com>')).toEqual({ email: "hi@example.com", name: "Ads Talk" });
    expect(parseFromAddress("not an address")).toBeNull();
    expect(escapeHtml(`<script>"x"&'y'</script>`)).toBe("&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;");
    const invite = inviteEmail("b@example.com", {
      inviterName: "<b>Eve</b>",
      orgName: "Org",
      role: "editor",
      inviteUrl: "https://ads.example/invite/t",
    });
    expect(invite.html).not.toContain("<b>Eve</b>");
    expect(invite.html).toContain("&lt;b&gt;Eve&lt;/b&gt;");
  });
});
