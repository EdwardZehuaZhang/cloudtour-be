import { Hono } from "hono";
import { z } from "zod";
import { requireOrgRole, requireAuth, slugify } from "../lib/api-utils";
import { PLAN_LIMITS } from "../lib/plan-limits";
import { createServiceClient } from "@cloudtour/db";
import { sendInviteEmail } from "../lib/email";
import { getStripe, STRIPE_PRICE_IDS } from "../lib/stripe";
import Stripe from "stripe";

const orgs = new Hono();

const position3dSchema = z.object({ x: z.number(), y: z.number(), z: z.number() });
const cameraPositionSchema = z.object({ position: position3dSchema, target: position3dSchema });
type SplatFileFormat = "ply" | "splat" | "spz";

function detectSplatFormat(header: Uint8Array): SplatFileFormat {
  if (header.length >= 4 && header[0] === 0x70 && header[1] === 0x6c && header[2] === 0x79 && header[3] === 0x0a) return "ply";
  if (header.length >= 3 && header[0] === 0x53 && header[1] === 0x50 && header[2] === 0x5a) return "spz";
  return "splat";
}

// ---- MEMBERS ----

orgs.get("/:orgId/members", async (c) => {
  const orgId = c.req.param("orgId");
  const auth = await requireOrgRole(c, orgId, "viewer");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: members, error } = await supabase.from("org_members").select("id, org_id, user_id, invited_email, role, joined_at, created_at").eq("org_id", orgId).order("created_at", { ascending: true });
  if (error) return c.json({ error: "Failed to fetch members" }, 500);
  const userIds = members.map((m) => m.user_id).filter((id): id is string => id !== null);
  let profiles: { id: string; display_name: string; avatar_url: string | null; username: string }[] = [];
  if (userIds.length > 0) {
    const { data: profileRows } = await supabase.from("profiles").select("id, display_name, avatar_url, username").in("id", userIds);
    profiles = profileRows ?? [];
  }
  return c.json({ data: members.map((m) => { const p = profiles.find((pr) => pr.id === m.user_id); return { ...m, display_name: p?.display_name ?? null, avatar_url: p?.avatar_url ?? null, username: p?.username ?? null }; }) });
});

const inviteMemberSchema = z.object({ invited_email: z.string().email().max(255), role: z.enum(["admin", "editor", "viewer"]) });

orgs.post("/:orgId/members", async (c) => {
  const orgId = c.req.param("orgId");
  const auth = await requireOrgRole(c, orgId, "admin");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = inviteMemberSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);
  const supabase = auth.serviceClient;
  const limits = PLAN_LIMITS[auth.plan];
  const { invited_email, role } = parsed.data;
  const { data: existingMembers } = await supabase.from("org_members").select("id, invited_email, user_id").eq("org_id", orgId);
  const alreadyInvited = (existingMembers ?? []).some((m) => m.invited_email?.toLowerCase() === invited_email.toLowerCase());
  if (alreadyInvited) return c.json({ error: "This email has already been invited" }, 409);
  if (limits.members !== null && (existingMembers ?? []).length >= limits.members) return c.json({ error: "PLAN_LIMIT_EXCEEDED", limit: "members", upgrade_url: "/pricing" }, 403);
  const { data: member, error } = await supabase.from("org_members").insert({ org_id: orgId, invited_email: invited_email.toLowerCase(), role, user_id: null, joined_at: null }).select("id, org_id, invited_email, invite_token, role, created_at").single();
  if (error) return c.json({ error: "Failed to create invitation" }, 500);
  const { data: org } = await supabase.from("organizations").select("name").eq("id", orgId).single();
  if (member.invite_token) sendInviteEmail({ to: invited_email, orgName: org?.name ?? "an organization", inviteToken: member.invite_token, role }).catch(() => {});
  return c.json({ id: member.id, org_id: member.org_id, invited_email: member.invited_email, role: member.role, created_at: member.created_at }, 201);
});

orgs.delete("/:orgId/members/:memberId", async (c) => {
  const orgId = c.req.param("orgId");
  const memberId = c.req.param("memberId");
  const auth = await requireOrgRole(c, orgId, "admin");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: member, error: fetchError } = await supabase.from("org_members").select("id, role, org_id").eq("id", memberId).eq("org_id", orgId).single();
  if (fetchError || !member) return c.json({ error: "Member not found" }, 404);
  if (member.role === "owner") return c.json({ error: "Cannot remove the organization owner" }, 403);
  const { error: deleteError } = await supabase.from("org_members").delete().eq("id", memberId).eq("org_id", orgId);
  if (deleteError) return c.json({ error: "Failed to remove member" }, 500);
  return c.json({ success: true });
});

// ---- BILLING ----

const createCheckoutSchema = z.object({ plan: z.enum(["pro", "enterprise"]) });

orgs.post("/:orgId/billing", async (c) => {
  const orgId = c.req.param("orgId");
  const auth = await requireOrgRole(c, orgId, "owner");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = createCheckoutSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);
  const { plan } = parsed.data;
  const priceId = STRIPE_PRICE_IDS[plan];
  if (!priceId) return c.json({ error: "Invalid plan" }, 400);
  const supabase = auth.serviceClient;
  const { data: orgData } = await supabase.from("organizations").select("name, stripe_customer_id").eq("id", orgId).single();
  const appUrl = process.env.APP_URL ?? "http://localhost:3000";
  const stripe = getStripe();
  const sessionParams: Stripe.Checkout.SessionCreateParams = {
    mode: "subscription", line_items: [{ price: priceId, quantity: 1 }],
    success_url: `${appUrl}/dashboard/settings?billing=success`,
    cancel_url: `${appUrl}/dashboard/settings?billing=cancelled`,
    metadata: { org_id: orgId, plan }, subscription_data: { metadata: { org_id: orgId, plan } },
  };
  if (orgData?.stripe_customer_id) sessionParams.customer = orgData.stripe_customer_id;
  try { const session = await stripe.checkout.sessions.create(sessionParams); return c.json({ url: session.url }, 201); }
  catch (err) { console.error("Stripe checkout failed:", err); return c.json({ error: "Failed to create checkout session" }, 500); }
});

orgs.get("/:orgId/billing", async (c) => {
  const orgId = c.req.param("orgId");
  const auth = await requireOrgRole(c, orgId, "owner");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: orgData } = await supabase.from("organizations").select("stripe_customer_id").eq("id", orgId).single();
  if (!orgData?.stripe_customer_id) return c.json({ error: "No billing account found." }, 404);
  const stripe = getStripe();
  const appUrl = process.env.APP_URL ?? "http://localhost:3000";
  try {
    const portalSession = await stripe.billingPortal.sessions.create({ customer: orgData.stripe_customer_id, return_url: `${appUrl}/dashboard/settings` });
    return c.json({ url: portalSession.url });
  } catch (err) { return c.json({ error: "Failed to create billing portal session" }, 500); }
});

// ---- TOURS ----

orgs.get("/:orgId/tours", async (c) => {
  const orgId = c.req.param("orgId");
  const auth = await requireOrgRole(c, orgId, "viewer");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const page = Math.max(1, parseInt(c.req.query("page") ?? "1") || 1);
  const limit = Math.min(50, Math.max(1, parseInt(c.req.query("limit") ?? "20") || 20));
  const offset = (page - 1) * limit;
  const supabase = auth.serviceClient;
  const { count } = await supabase.from("tours").select("id", { count: "exact", head: true }).eq("org_id", orgId);
  const { data: toursData, error } = await supabase.from("tours").select("id, title, slug, description, status, category, tags, location, cover_image_url, view_count, created_by, created_at, updated_at").eq("org_id", orgId).order("created_at", { ascending: false }).range(offset, offset + limit - 1);
  if (error) return c.json({ error: "Failed to fetch tours" }, 500);
  return c.json({ data: toursData, pagination: { page, limit, total: count ?? 0, total_pages: Math.ceil((count ?? 0) / limit) } });
});

const createTourSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  category: z.enum(["real_estate", "tourism", "museum", "education", "other"]).optional().default("other"),
  tags: z.array(z.string().max(50)).max(20).optional().default([]),
  location: z.string().max(200).nullable().optional(),
});

orgs.post("/:orgId/tours", async (c) => {
  const orgId = c.req.param("orgId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = createTourSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);
  const supabase = auth.serviceClient;
  const limits = PLAN_LIMITS[auth.plan];
  if (limits.tours !== null) {
    const { count } = await supabase.from("tours").select("id", { count: "exact", head: true }).eq("org_id", orgId);
    if ((count ?? 0) >= limits.tours) return c.json({ error: "PLAN_LIMIT_EXCEEDED", limit: "tours", upgrade_url: "/pricing" }, 403);
  }
  const baseSlug = slugify(parsed.data.title);
  let slug = baseSlug; let counter = 2;
  while (true) {
    const { data: existing } = await supabase.from("tours").select("id").eq("slug", slug).limit(1);
    if (!existing || existing.length === 0) break;
    slug = `${baseSlug}-${counter}`; counter++;
  }
  const { data: tour, error } = await supabase.from("tours").insert({ org_id: orgId, title: parsed.data.title, slug, description: parsed.data.description ?? null, category: parsed.data.category, tags: parsed.data.tags, location: parsed.data.location ?? null, created_by: auth.userId }).select().single();
  if (error) { if (error.code === "23505") return c.json({ error: "Tour slug conflict" }, 409); return c.json({ error: "Failed to create tour" }, 500); }
  return c.json(tour, 201);
});

const updateTourSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  slug: z.string().min(1).max(200).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
  description: z.string().max(2000).nullable().optional(),
  category: z.enum(["real_estate", "tourism", "museum", "education", "other"]).optional(),
  tags: z.array(z.string().max(50)).max(20).optional(),
  location: z.string().max(200).nullable().optional(),
  cover_image_url: z.string().url().nullable().optional(),
}).strict();

orgs.get("/:orgId/tours/:tourId", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId");
  const auth = await requireOrgRole(c, orgId, "viewer");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: tour, error } = await supabase.from("tours").select("id, org_id, title, slug, description, status, category, tags, location, cover_image_url, view_count, created_by, created_at, updated_at").eq("id", tourId).eq("org_id", orgId).single();
  if (error || !tour) return c.json({ error: "Tour not found" }, 404);
  const { data: scenes } = await supabase.from("scenes").select("id, title, description, sort_order, splat_url, splat_file_format, thumbnail_url, default_camera_position, created_at, updated_at").eq("tour_id", tourId).order("sort_order", { ascending: true });
  return c.json({ ...tour, scenes: scenes ?? [] });
});

orgs.patch("/:orgId/tours/:tourId", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = updateTourSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);
  if (Object.keys(parsed.data).length === 0) return c.json({ error: "No fields to update" }, 400);
  const supabase = auth.serviceClient;
  if (parsed.data.slug) {
    const { data: existing } = await supabase.from("tours").select("id").eq("slug", parsed.data.slug).neq("id", tourId).maybeSingle();
    if (existing) return c.json({ error: "Slug already in use", field: "slug" }, 409);
  }
  const { data: tour, error } = await supabase.from("tours").update(parsed.data).eq("id", tourId).eq("org_id", orgId).select().single();
  if (error || !tour) return c.json({ error: "Tour not found or update failed" }, 404);
  return c.json(tour);
});

orgs.delete("/:orgId/tours/:tourId", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId");
  const auth = await requireOrgRole(c, orgId, "admin");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const { error } = await auth.serviceClient.from("tours").delete().eq("id", tourId).eq("org_id", orgId);
  if (error) return c.json({ error: "Failed to delete tour" }, 500);
  return c.json({ success: true });
});

orgs.post("/:orgId/tours/:tourId/publish", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const { data: tour, error } = await auth.serviceClient.from("tours").update({ status: "published" }).eq("id", tourId).eq("org_id", orgId).select().single();
  if (error || !tour) return c.json({ error: "Tour not found" }, 404);
  return c.json(tour);
});

// ---- FLOOR PLAN ----

const updateScenePositionsSchema = z.object({ scene_positions: z.array(z.object({ scene_id: z.string().uuid(), x: z.number().min(0).max(1), y: z.number().min(0).max(1) })) });

orgs.get("/:orgId/tours/:tourId/floor-plan", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId");
  const auth = await requireOrgRole(c, orgId, "viewer");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const { data: floorPlan, error } = await supabase.from("floor_plans").select("*").eq("tour_id", tourId).maybeSingle();
  if (error) return c.json({ error: "Failed to fetch floor plan" }, 500);
  return c.json({ data: floorPlan });
});

orgs.patch("/:orgId/tours/:tourId/floor-plan", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = updateScenePositionsSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Invalid input", details: parsed.error.flatten() }, 400);
  const { data: fp, error } = await supabase.from("floor_plans").update({ scene_positions: parsed.data.scene_positions }).eq("tour_id", tourId).select().single();
  if (error || !fp) return c.json({ error: "Floor plan not found" }, 404);
  return c.json({ data: fp });
});

orgs.delete("/:orgId/tours/:tourId/floor-plan", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId");
  const auth = await requireOrgRole(c, orgId, "admin");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const { error } = await supabase.from("floor_plans").delete().eq("tour_id", tourId);
  if (error) return c.json({ error: "Failed to delete floor plan" }, 500);
  return c.json({ success: true });
});

orgs.post("/:orgId/tours/:tourId/floor-plan/upload", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const storagePath = `${orgId}/floor-plans/${tourId}.webp`;
  await supabase.storage.from("assets").remove([storagePath]);
  const { data: signedUrl, error: signError } = await supabase.storage.from("assets").createSignedUploadUrl(storagePath);
  if (signError || !signedUrl) return c.json({ error: "Failed to create upload URL" }, 500);
  return c.json({ upload_url: signedUrl.signedUrl, token: signedUrl.token, path: signedUrl.path, expires_in: 900 });
});

orgs.put("/:orgId/tours/:tourId/floor-plan/upload", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const storagePath = `${orgId}/floor-plans/${tourId}.webp`;
  const { data: files } = await supabase.storage.from("assets").list(`${orgId}/floor-plans`, { search: `${tourId}.webp` });
  if (!files?.find((f) => f.name === `${tourId}.webp`)) return c.json({ error: "No uploaded file found." }, 404);
  const { data: signedData, error: signedError } = await supabase.storage.from("assets").createSignedUrl(storagePath, 60 * 60 * 24 * 365 * 10);
  if (signedError || !signedData) return c.json({ error: "Failed to generate image URL" }, 500);
  const { data: existing } = await supabase.from("floor_plans").select("id").eq("tour_id", tourId).maybeSingle();
  let floorPlan;
  if (existing) { const { data, error } = await supabase.from("floor_plans").update({ image_url: signedData.signedUrl }).eq("id", existing.id).select().single(); if (error) return c.json({ error: "Failed to update floor plan" }, 500); floorPlan = data; }
  else { const { data, error } = await supabase.from("floor_plans").insert({ tour_id: tourId, image_url: signedData.signedUrl }).select().single(); if (error) return c.json({ error: "Failed to create floor plan" }, 500); floorPlan = data; }
  return c.json({ data: floorPlan });
});

// ---- SCENES ----

orgs.get("/:orgId/tours/:tourId/scenes", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId");
  const auth = await requireOrgRole(c, orgId, "viewer");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const { data: scenes, error } = await supabase.from("scenes").select("id, tour_id, title, description, sort_order, splat_url, splat_file_format, thumbnail_url, default_camera_position, created_at, updated_at").eq("tour_id", tourId).order("sort_order", { ascending: true });
  if (error) return c.json({ error: "Failed to fetch scenes" }, 500);
  return c.json({ data: scenes ?? [] });
});

const createSceneSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  default_camera_position: cameraPositionSchema.nullable().optional(),
});

orgs.post("/:orgId/tours/:tourId/scenes", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = createSceneSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);
  const supabase = auth.serviceClient;
  const limits = PLAN_LIMITS[auth.plan];
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  if (limits.scenes_per_tour !== null) {
    const { count } = await supabase.from("scenes").select("id", { count: "exact", head: true }).eq("tour_id", tourId);
    if ((count ?? 0) >= limits.scenes_per_tour) return c.json({ error: "PLAN_LIMIT_EXCEEDED", limit: "scenes_per_tour", upgrade_url: "/pricing" }, 403);
  }
  const { data: lastScene } = await supabase.from("scenes").select("sort_order").eq("tour_id", tourId).order("sort_order", { ascending: false }).limit(1).single();
  const nextSortOrder = lastScene ? lastScene.sort_order + 1 : 0;
  const { data: scene, error } = await supabase.from("scenes").insert({ tour_id: tourId, title: parsed.data.title, description: parsed.data.description ?? null, sort_order: nextSortOrder, default_camera_position: parsed.data.default_camera_position ?? null }).select().single();
  if (error) return c.json({ error: "Failed to create scene" }, 500);
  return c.json(scene, 201);
});

const updateSceneSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  sort_order: z.number().int().min(0).optional(),
  default_camera_position: cameraPositionSchema.nullable().optional(),
}).strict();

orgs.patch("/:orgId/tours/:tourId/scenes/:sceneId", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = updateSceneSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);
  if (Object.keys(parsed.data).length === 0) return c.json({ error: "No fields to update" }, 400);
  const supabase = auth.serviceClient;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const { data: scene, error } = await supabase.from("scenes").update(parsed.data).eq("id", sceneId).eq("tour_id", tourId).select().single();
  if (error || !scene) return c.json({ error: "Scene not found or update failed" }, 404);
  return c.json(scene);
});

orgs.delete("/:orgId/tours/:tourId/scenes/:sceneId", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId");
  const auth = await requireOrgRole(c, orgId, "admin");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const { error } = await supabase.from("scenes").delete().eq("id", sceneId).eq("tour_id", tourId);
  if (error) return c.json({ error: "Failed to delete scene" }, 500);
  return c.json({ success: true });
});

// Scene thumbnail
orgs.post("/:orgId/tours/:tourId/scenes/:sceneId/thumbnail", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const { data: scene, error: sceneError } = await supabase.from("scenes").select("id").eq("id", sceneId).eq("tour_id", tourId).single();
  if (sceneError || !scene) return c.json({ error: "Scene not found" }, 404);
  const sp = `${orgId}/${tourId}/${sceneId}/thumbnail.webp`;
  await supabase.storage.from("thumbnails").remove([sp]);
  const { data: s, error: se } = await supabase.storage.from("thumbnails").createSignedUploadUrl(sp);
  if (se || !s) return c.json({ error: "Failed to create upload URL" }, 500);
  return c.json({ upload_url: s.signedUrl, token: s.token, path: s.path, expires_in: 900 });
});

orgs.put("/:orgId/tours/:tourId/scenes/:sceneId/thumbnail", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const { data: scene, error: sceneError } = await supabase.from("scenes").select("id").eq("id", sceneId).eq("tour_id", tourId).single();
  if (sceneError || !scene) return c.json({ error: "Scene not found" }, 404);
  const sp = `${orgId}/${tourId}/${sceneId}/thumbnail.webp`;
  const { data: files } = await supabase.storage.from("thumbnails").list(`${orgId}/${tourId}/${sceneId}`, { search: "thumbnail.webp" });
  if (!files?.find((f) => f.name === "thumbnail.webp")) return c.json({ error: "No uploaded thumbnail found." }, 404);
  const { data: urlData } = supabase.storage.from("thumbnails").getPublicUrl(sp);
  const { data: updatedScene, error: ue } = await supabase.from("scenes").update({ thumbnail_url: urlData.publicUrl }).eq("id", sceneId).eq("tour_id", tourId).select().single();
  if (ue || !updatedScene) return c.json({ error: "Failed to update scene" }, 500);
  return c.json({ scene: updatedScene, thumbnail_url: urlData.publicUrl });
});

orgs.delete("/:orgId/tours/:tourId/scenes/:sceneId/thumbnail", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const { data: scene, error: sceneError } = await supabase.from("scenes").select("id, thumbnail_url").eq("id", sceneId).eq("tour_id", tourId).single();
  if (sceneError || !scene) return c.json({ error: "Scene not found" }, 404);
  await supabase.storage.from("thumbnails").remove([`${orgId}/${tourId}/${sceneId}/thumbnail.webp`]);
  const { data: us, error: ue } = await supabase.from("scenes").update({ thumbnail_url: null }).eq("id", sceneId).eq("tour_id", tourId).select().single();
  if (ue || !us) return c.json({ error: "Failed to update scene" }, 500);
  return c.json({ scene: us });
});

// Splat upload
const uploadRequestSchema = z.object({ format: z.enum(["ply", "splat", "spz"]) });

orgs.post("/:orgId/tours/:tourId/scenes/:sceneId/upload", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = uploadRequestSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);
  const supabase = auth.serviceClient;
  const limits = PLAN_LIMITS[auth.plan];
  const format = parsed.data.format as SplatFileFormat;
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const { data: scene, error: sceneError } = await supabase.from("scenes").select("id").eq("id", sceneId).eq("tour_id", tourId).single();
  if (sceneError || !scene) return c.json({ error: "Scene not found" }, 404);
  const { data: org } = await supabase.from("organizations").select("storage_used_bytes").eq("id", orgId).single();
  if (org && limits.storage_bytes !== null && org.storage_used_bytes >= limits.storage_bytes) return c.json({ error: "PLAN_LIMIT_EXCEEDED", limit: "storage", upgrade_url: "/pricing" }, 403);
  const sp = `${orgId}/${tourId}/${sceneId}/scene.${format}`;
  await supabase.storage.from("splat-files").remove([sp]);
  const { data: s, error: se } = await supabase.storage.from("splat-files").createSignedUploadUrl(sp);
  if (se || !s) return c.json({ error: "Failed to create upload URL" }, 500);
  return c.json({ upload_url: s.signedUrl, token: s.token, path: s.path, format, expires_in: 900 });
});

orgs.post("/:orgId/tours/:tourId/scenes/:sceneId/upload/confirm", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const limits = PLAN_LIMITS[auth.plan];
  const { data: tour, error: tourError } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (tourError || !tour) return c.json({ error: "Tour not found" }, 404);
  const { data: scene, error: sceneError } = await supabase.from("scenes").select("id, splat_url").eq("id", sceneId).eq("tour_id", tourId).single();
  if (sceneError || !scene) return c.json({ error: "Scene not found" }, 404);
  const basePath = `${orgId}/${tourId}/${sceneId}`;
  const exts: SplatFileFormat[] = ["ply", "splat", "spz"];
  let uploadedPath: string | null = null; let fileSize = 0;
  for (const ext of exts) {
    const fp = `${basePath}/scene.${ext}`;
    const { data: files } = await supabase.storage.from("splat-files").list(basePath, { search: `scene.${ext}` });
    if (files?.length) { const f = files.find((f) => f.name === `scene.${ext}`); if (f) { uploadedPath = fp; fileSize = f.metadata?.size ?? 0; break; } }
  }
  if (!uploadedPath) return c.json({ error: "No uploaded file found." }, 404);
  const { data: org } = await supabase.from("organizations").select("storage_used_bytes").eq("id", orgId).single();
  if (org && limits.storage_bytes !== null && org.storage_used_bytes + fileSize > limits.storage_bytes) {
    await supabase.storage.from("splat-files").remove([uploadedPath]);
    return c.json({ error: "PLAN_LIMIT_EXCEEDED", limit: "storage", upgrade_url: "/pricing" }, 403);
  }
  const { data: fileData, error: de } = await supabase.storage.from("splat-files").download(uploadedPath);
  if (de || !fileData) return c.json({ error: "Failed to read uploaded file" }, 500);
  const headerBytes = new Uint8Array(await fileData.slice(0, 16).arrayBuffer());
  const detectedFormat = detectSplatFormat(headerBytes);
  const correctPath = `${basePath}/scene.${detectedFormat}`;
  if (uploadedPath !== correctPath) {
    const { error: ce } = await supabase.storage.from("splat-files").copy(uploadedPath, correctPath);
    if (ce) return c.json({ error: "Failed to process uploaded file" }, 500);
    await supabase.storage.from("splat-files").remove([uploadedPath]);
  }
  const { data: urlData } = await supabase.storage.from("splat-files").createSignedUrl(correctPath, 60 * 60 * 24 * 365);
  const splatUrl = urlData?.signedUrl ?? correctPath;
  const { data: us, error: ue } = await supabase.from("scenes").update({ splat_url: splatUrl, splat_file_format: detectedFormat }).eq("id", sceneId).eq("tour_id", tourId).select().single();
  if (ue || !us) return c.json({ error: "Failed to update scene" }, 500);
  if (org) await supabase.from("organizations").update({ storage_used_bytes: Math.max(0, org.storage_used_bytes + fileSize) }).eq("id", orgId);
  return c.json({ scene: us, detected_format: detectedFormat, file_size: fileSize });
});

// ---- WAYPOINTS ----

const createWaypointSchema = z.object({ target_scene_id: z.string().uuid(), label: z.string().min(1).max(200), icon: z.string().max(50).nullable().optional(), position_3d: position3dSchema });
const updateWaypointSchema = z.object({ target_scene_id: z.string().uuid().optional(), label: z.string().min(1).max(200).optional(), icon: z.string().max(50).nullable().optional(), position_3d: position3dSchema.optional() }).strict();

orgs.get("/:orgId/tours/:tourId/scenes/:sceneId/waypoints", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId");
  const auth = await requireOrgRole(c, orgId, "viewer");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: t } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (!t) return c.json({ error: "Tour not found" }, 404);
  const { data: s } = await supabase.from("scenes").select("id").eq("id", sceneId).eq("tour_id", tourId).single();
  if (!s) return c.json({ error: "Scene not found" }, 404);
  const { data: waypoints, error } = await supabase.from("waypoints").select("id, scene_id, target_scene_id, label, icon, position_3d, created_at, updated_at").eq("scene_id", sceneId);
  if (error) return c.json({ error: "Failed to fetch waypoints" }, 500);
  return c.json({ data: waypoints ?? [] });
});

orgs.post("/:orgId/tours/:tourId/scenes/:sceneId/waypoints", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = createWaypointSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);
  const supabase = auth.serviceClient;
  const { data: t } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (!t) return c.json({ error: "Tour not found" }, 404);
  const { data: s } = await supabase.from("scenes").select("id").eq("id", sceneId).eq("tour_id", tourId).single();
  if (!s) return c.json({ error: "Scene not found" }, 404);
  const { data: ts } = await supabase.from("scenes").select("id").eq("id", parsed.data.target_scene_id).eq("tour_id", tourId).single();
  if (!ts) return c.json({ error: "Target scene not found in this tour" }, 400);
  const { data: waypoint, error } = await supabase.from("waypoints").insert({ scene_id: sceneId, target_scene_id: parsed.data.target_scene_id, label: parsed.data.label, icon: parsed.data.icon ?? null, position_3d: parsed.data.position_3d }).select().single();
  if (error) return c.json({ error: "Failed to create waypoint" }, 500);
  return c.json(waypoint, 201);
});

orgs.patch("/:orgId/tours/:tourId/scenes/:sceneId/waypoints/:waypointId", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId"); const waypointId = c.req.param("waypointId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = updateWaypointSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);
  if (Object.keys(parsed.data).length === 0) return c.json({ error: "No fields to update" }, 400);
  const supabase = auth.serviceClient;
  const { data: t } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (!t) return c.json({ error: "Tour not found" }, 404);
  if (parsed.data.target_scene_id) { const { data: ts } = await supabase.from("scenes").select("id").eq("id", parsed.data.target_scene_id).eq("tour_id", tourId).single(); if (!ts) return c.json({ error: "Target scene not found in this tour" }, 400); }
  const { data: waypoint, error } = await supabase.from("waypoints").update(parsed.data).eq("id", waypointId).eq("scene_id", sceneId).select().single();
  if (error || !waypoint) return c.json({ error: "Waypoint not found or update failed" }, 404);
  return c.json(waypoint);
});

orgs.delete("/:orgId/tours/:tourId/scenes/:sceneId/waypoints/:waypointId", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId"); const waypointId = c.req.param("waypointId");
  const auth = await requireOrgRole(c, orgId, "admin");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: t } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (!t) return c.json({ error: "Tour not found" }, 404);
  const { error } = await supabase.from("waypoints").delete().eq("id", waypointId).eq("scene_id", sceneId);
  if (error) return c.json({ error: "Failed to delete waypoint" }, 500);
  return c.json({ success: true });
});

// ---- HOTSPOTS ----

const createHotspotSchema = z.object({ title: z.string().min(1).max(200), content_type: z.enum(["text", "image", "video", "audio", "link"]).default("text"), content_markdown: z.string().max(10000).nullable().optional(), media_url: z.string().url().nullable().optional(), icon: z.string().max(50).nullable().optional(), position_3d: position3dSchema });
const updateHotspotSchema = z.object({ title: z.string().min(1).max(200).optional(), content_type: z.enum(["text", "image", "video", "audio", "link"]).optional(), content_markdown: z.string().max(10000).nullable().optional(), media_url: z.string().url().nullable().optional(), icon: z.string().max(50).nullable().optional(), position_3d: position3dSchema.optional() }).strict();

orgs.get("/:orgId/tours/:tourId/scenes/:sceneId/hotspots", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId");
  const auth = await requireOrgRole(c, orgId, "viewer");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: t } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (!t) return c.json({ error: "Tour not found" }, 404);
  const { data: s } = await supabase.from("scenes").select("id").eq("id", sceneId).eq("tour_id", tourId).single();
  if (!s) return c.json({ error: "Scene not found" }, 404);
  const { data: hotspots, error } = await supabase.from("hotspots").select("id, scene_id, title, content_type, content_markdown, media_url, icon, position_3d, created_at, updated_at").eq("scene_id", sceneId);
  if (error) return c.json({ error: "Failed to fetch hotspots" }, 500);
  return c.json({ data: hotspots ?? [] });
});

orgs.post("/:orgId/tours/:tourId/scenes/:sceneId/hotspots", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = createHotspotSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);
  const supabase = auth.serviceClient;
  const { data: t } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (!t) return c.json({ error: "Tour not found" }, 404);
  const { data: s } = await supabase.from("scenes").select("id").eq("id", sceneId).eq("tour_id", tourId).single();
  if (!s) return c.json({ error: "Scene not found" }, 404);
  const { data: hotspot, error } = await supabase.from("hotspots").insert({ scene_id: sceneId, title: parsed.data.title, content_type: parsed.data.content_type, content_markdown: parsed.data.content_markdown ?? null, media_url: parsed.data.media_url ?? null, icon: parsed.data.icon ?? null, position_3d: parsed.data.position_3d }).select().single();
  if (error) return c.json({ error: "Failed to create hotspot" }, 500);
  return c.json(hotspot, 201);
});

orgs.patch("/:orgId/tours/:tourId/scenes/:sceneId/hotspots/:hotspotId", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId"); const hotspotId = c.req.param("hotspotId");
  const auth = await requireOrgRole(c, orgId, "editor");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = updateHotspotSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);
  if (Object.keys(parsed.data).length === 0) return c.json({ error: "No fields to update" }, 400);
  const supabase = auth.serviceClient;
  const { data: t } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (!t) return c.json({ error: "Tour not found" }, 404);
  const { data: hotspot, error } = await supabase.from("hotspots").update(parsed.data).eq("id", hotspotId).eq("scene_id", sceneId).select().single();
  if (error || !hotspot) return c.json({ error: "Hotspot not found or update failed" }, 404);
  return c.json(hotspot);
});

orgs.delete("/:orgId/tours/:tourId/scenes/:sceneId/hotspots/:hotspotId", async (c) => {
  const orgId = c.req.param("orgId"); const tourId = c.req.param("tourId"); const sceneId = c.req.param("sceneId"); const hotspotId = c.req.param("hotspotId");
  const auth = await requireOrgRole(c, orgId, "admin");
  if (!auth) return c.json({ error: "Forbidden" }, 403);
  const supabase = auth.serviceClient;
  const { data: t } = await supabase.from("tours").select("id").eq("id", tourId).eq("org_id", orgId).single();
  if (!t) return c.json({ error: "Tour not found" }, 404);
  const { error } = await supabase.from("hotspots").delete().eq("id", hotspotId).eq("scene_id", sceneId);
  if (error) return c.json({ error: "Failed to delete hotspot" }, 500);
  return c.json({ success: true });
});

export default orgs;
