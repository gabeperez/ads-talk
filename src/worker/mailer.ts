// Transactional email through the Cloudflare Email Service `send_email` binding.
// Sending never throws into a request: callers get { sent: false, reason } and show a fallback.

export interface MailerEnv {
  EMAIL?: SendEmail;
  EMAIL_FROM?: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export type MailResult = { sent: true; messageId: string } | { sent: false; reason: string };

export function parseFromAddress(raw: string | undefined): { email: string; name: string } | null {
  const value = (raw || "").trim();
  if (!value) return null;
  const angled = value.match(/^(.*)<([^<>\s]+@[^<>\s]+)>\s*$/);
  if (angled) {
    const name = angled[1]!.trim().replace(/^"|"$/g, "");
    return { email: angled[2]!, name: name || "Ads Talk" };
  }
  if (/^[^\s@<>]+@[^\s@<>]+$/.test(value)) return { email: value, name: "Ads Talk" };
  return null;
}

export function isMailerConfigured(env: MailerEnv): boolean {
  return Boolean(env.EMAIL && parseFromAddress(env.EMAIL_FROM));
}

export async function sendMail(env: MailerEnv, message: MailMessage): Promise<MailResult> {
  const from = parseFromAddress(env.EMAIL_FROM);
  if (!env.EMAIL) return logSkip("EMAIL binding is not configured", message);
  if (!from) return logSkip("EMAIL_FROM is not set", message);
  try {
    const res = await env.EMAIL.send({
      from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    return { sent: true, messageId: res?.messageId ?? "" };
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
    const msg = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ level: "error", message: "email send failed", code, error: msg, subject: message.subject }));
    return { sent: false, reason: code || "send_failed" };
  }
}

function logSkip(reason: string, message: MailMessage): MailResult {
  console.warn(JSON.stringify({ level: "warn", message: "email skipped", reason, subject: message.subject }));
  return { sent: false, reason };
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function layout(heading: string, paragraphs: string[], action: { label: string; url: string }, footer: string): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px">${escapeHtml(p)}</p>`).join("");
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f3ef;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1c1b19">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e4e0d8;border-radius:8px;padding:28px">
<h1 style="margin:0 0 16px;font-size:20px;font-weight:600">${escapeHtml(heading)}</h1>
${body}
<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="display:inline-block;background:#0f6e6a;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600">${escapeHtml(action.label)}</a></p>
<p style="margin:0 0 8px;font-size:13px;color:#5c5850">If the button does not work, paste this link into your browser:</p>
<p style="margin:0 0 16px;font-size:13px;word-break:break-all"><a href="${escapeHtml(action.url)}" style="color:#0f6e6a">${escapeHtml(action.url)}</a></p>
<p style="margin:0;font-size:13px;color:#5c5850">${escapeHtml(footer)}</p>
</div></body></html>`;
}

export function passwordResetEmail(to: string, resetUrl: string): MailMessage {
  const footer = "If you did not ask for this, ignore this email. Your password stays the same.";
  return {
    to,
    subject: "Reset your Ads Talk password",
    text: `Someone asked to reset the password for your Ads Talk account.\n\nReset it here (the link works once and expires in 30 minutes):\n${resetUrl}\n\n${footer}\n`,
    html: layout(
      "Reset your password",
      ["Someone asked to reset the password for your Ads Talk account.", "The link works once and expires in 30 minutes."],
      { label: "Choose a new password", url: resetUrl },
      footer,
    ),
  };
}

export function verifyEmailMessage(to: string, verifyUrl: string): MailMessage {
  const footer = "If you did not create an Ads Talk account, ignore this email.";
  return {
    to,
    subject: "Confirm your email for Ads Talk",
    text: `Confirm this email address to connect ad platforms and approve campaigns in Ads Talk:\n${verifyUrl}\n\nThe link expires in 48 hours.\n\n${footer}\n`,
    html: layout(
      "Confirm your email",
      ["Confirm this email address to connect ad platforms and approve campaigns in Ads Talk.", "The link expires in 48 hours."],
      { label: "Confirm email", url: verifyUrl },
      footer,
    ),
  };
}

export function inviteEmail(to: string, params: { inviterName: string; orgName: string; role: string; inviteUrl: string }): MailMessage {
  const intro = `${params.inviterName} invited you to join ${params.orgName} on Ads Talk as ${params.role}.`;
  const footer = "The invite expires in 72 hours. If you were not expecting it, ignore this email.";
  return {
    to,
    subject: `${params.inviterName} invited you to ${params.orgName} on Ads Talk`,
    text: `${intro}\n\nAccept the invite:\n${params.inviteUrl}\n\n${footer}\n`,
    html: layout("You have been invited", [intro], { label: "Accept invite", url: params.inviteUrl }, footer),
  };
}
