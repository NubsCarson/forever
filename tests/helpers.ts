import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AuthSessionView, BillingUsageResponse } from "../shared/types.js";

export const TEST_STRIPE_WEBHOOK_SECRET = "whsec_test_forever_9f8e7d6c5b4a3210";

export function signStripePayload(
  rawBody: string,
  secret = TEST_STRIPE_WEBHOOK_SECRET,
  timestampSeconds = Math.floor(Date.now() / 1000),
): string {
  const digest = crypto
    .createHmac("sha256", secret)
    .update(`${timestampSeconds}.${rawBody}`, "utf8")
    .digest("hex");
  return `t=${timestampSeconds},v1=${digest}`;
}

export async function signInLocalUser(
  base: string,
  handle: string,
  displayName?: string,
  dmPublicKeyHex?: string,
): Promise<{
  token: string;
  cookiePair: string;
  session: AuthSessionView;
  billing: BillingUsageResponse;
}> {
  const res = await fetch(`${base}/api/auth/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      handle,
      ...(displayName ? { displayName } : {}),
      ...(dmPublicKeyHex ? { dmPublicKeyHex } : {}),
    }),
  });
  assert.equal(res.status, 201);
  const setCookie = res.headers.get("set-cookie") || "";
  const cookiePair = setCookie.split(";")[0];
  const body = (await res.json()) as {
    token: string;
    session: AuthSessionView;
    billing: BillingUsageResponse;
  };
  return { ...body, cookiePair };
}

export async function creditViaStripeWebhook(
  base: string,
  params: {
    userId: string;
    planId?: "forever" | "plus" | "pro";
    creditPackId?: "credits_5" | "credits_10" | "credits_25";
    eventType?: "checkout.session.completed" | "invoice.paid";
    eventId?: string;
    secret?: string;
  },
) {
  const eventId = params.eventId || `evt_${crypto.randomBytes(6).toString("hex")}`;
  const payload = JSON.stringify({
    id: eventId,
    type: params.eventType || "checkout.session.completed",
    data: {
      object: {
        id: `obj_${eventId}`,
        metadata: {
          userId: params.userId,
          ...(params.planId ? { planId: params.planId } : {}),
          ...(params.creditPackId ? { creditPackId: params.creditPackId } : {}),
        },
      },
    },
  });
  const res = await fetch(`${base}/api/webhooks/stripe`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Stripe-Signature": signStripePayload(payload, params.secret ?? TEST_STRIPE_WEBHOOK_SECRET),
    },
    body: payload,
  });
  assert.equal(res.status, 200);
  return res.json();
}
