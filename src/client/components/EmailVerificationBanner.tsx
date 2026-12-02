import { useEffect, useState } from "react";
import { ApiError, apiFetch, type AuthUser } from "../lib/api.ts";

// Shown until the signed-in user confirms their email. Hidden when the instance has no email
// delivery configured, since the confirmation link could never arrive.
export function EmailVerificationBanner({ user }: { user: AuthUser & { emailVerified?: boolean } }) {
  const unverified = user.emailVerified === false;
  const [deliveryEnabled, setDeliveryEnabled] = useState(false);
  const [status, setStatus] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!unverified) return;
    let active = true;
    apiFetch<{ emailDelivery?: boolean }>("/api/auth/me")
      .then((res) => {
        if (active) setDeliveryEnabled(Boolean(res.emailDelivery));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [unverified]);

  if (!unverified || !deliveryEnabled) return null;

  const resend = async () => {
    setSending(true);
    setStatus(null);
    try {
      await apiFetch("/api/auth/verify-email/resend", { method: "POST" });
      setStatus({ tone: "ok", text: `Sent. Check ${user.email}.` });
    } catch (err) {
      setStatus({ tone: "danger", text: err instanceof ApiError ? err.message : "Could not send the link" });
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Email confirmation"
      className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-md border px-4 py-3 text-sm"
      style={{ borderColor: "var(--brand-teal)", backgroundColor: "var(--brand-teal-tint)" }}
    >
      <p>
        Confirm <strong>{user.email}</strong> to connect ad platforms and approve campaigns.
        {status && (
          <span role="status" className="ml-2" style={{ color: status.tone === "danger" ? "var(--status-danger)" : undefined }}>
            {status.text}
          </span>
        )}
      </p>
      <button type="button" className="btn-secondary" disabled={sending} onClick={() => void resend()}>
        {sending ? "Sending..." : "Resend link"}
      </button>
    </div>
  );
}
