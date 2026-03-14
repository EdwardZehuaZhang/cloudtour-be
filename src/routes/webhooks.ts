import { Hono } from "hono";
import Stripe from "stripe";
import { getStripe } from "../lib/stripe";
import { createServiceClient } from "@cloudtour/db";
import type { Json } from "@cloudtour/db";
import type { Plan } from "@cloudtour/types";

const webhooks = new Hono();

webhooks.post("/stripe", async (c) => {
  const stripe = getStripe();
  const body = await c.req.text();
  const signature = c.req.header("stripe-signature");

  if (!signature) return c.json({ error: "Missing stripe-signature header" }, 400);

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) return c.json({ error: "Webhook secret not configured" }, 500);

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
  } catch (err) {
    console.error("Stripe webhook signature verification failed:", err);
    return c.json({ error: "Invalid signature" }, 400);
  }

  const supabase = createServiceClient();
  const orgId = extractOrgId(event);

  if (orgId) {
    const { error: insertError } = await supabase.from("billing_events").insert({
      org_id: orgId,
      stripe_event_id: event.id,
      event_type: event.type,
      payload: JSON.parse(JSON.stringify(event.data.object)) as Json,
    });
    if (insertError && insertError.code !== "23505") console.error("Failed to record billing event:", insertError);
    if (insertError?.code === "23505") return c.json({ received: true });
  }

  switch (event.type) {
    case "customer.subscription.created":
    case "customer.subscription.updated":
      await handleSubscriptionChange(supabase, event.data.object as Stripe.Subscription);
      break;
    case "customer.subscription.deleted":
      await handleSubscriptionDeleted(supabase, event.data.object as Stripe.Subscription);
      break;
    case "checkout.session.completed":
      await handleCheckoutCompleted(supabase, event.data.object as Stripe.Checkout.Session);
      break;
  }

  return c.json({ received: true });
});

function extractOrgId(event: Stripe.Event): string | null {
  const obj = event.data.object as Record<string, unknown>;
  const metadata = obj.metadata as Record<string, string> | undefined;
  if (metadata?.org_id) return metadata.org_id;
  const subDetails = obj.subscription_details as { metadata?: Record<string, string> } | undefined;
  if (subDetails?.metadata?.org_id) return subDetails.metadata.org_id;
  return null;
}

function planFromSubscription(subscription: Stripe.Subscription): Plan | null {
  const metadata = subscription.metadata;
  if (metadata?.plan && ["pro", "enterprise"].includes(metadata.plan)) return metadata.plan as Plan;
  return null;
}

async function handleSubscriptionChange(supabase: ReturnType<typeof createServiceClient>, subscription: Stripe.Subscription) {
  const orgId = subscription.metadata?.org_id;
  if (!orgId) return;
  const plan = planFromSubscription(subscription);
  if (!plan) return;
  if (subscription.status === "active" || subscription.status === "trialing") {
    await supabase.from("organizations").update({ plan, stripe_customer_id: typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id, stripe_subscription_id: subscription.id }).eq("id", orgId);
  }
}

async function handleSubscriptionDeleted(supabase: ReturnType<typeof createServiceClient>, subscription: Stripe.Subscription) {
  const orgId = subscription.metadata?.org_id;
  if (!orgId) return;
  await supabase.from("organizations").update({ plan: "free", stripe_subscription_id: null }).eq("id", orgId);
}

async function handleCheckoutCompleted(supabase: ReturnType<typeof createServiceClient>, session: Stripe.Checkout.Session) {
  const orgId = session.metadata?.org_id;
  if (!orgId || !session.customer) return;
  const customerId = typeof session.customer === "string" ? session.customer : session.customer.id;
  await supabase.from("organizations").update({ stripe_customer_id: customerId }).eq("id", orgId);
}

export default webhooks;
