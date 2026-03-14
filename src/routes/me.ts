import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../lib/api-utils";
import { createServiceClient } from "@cloudtour/db";

const me = new Hono();

me.get("/", async (c) => {
  const auth = await requireAuth(c);
  if (!auth) return c.json({ error: "Unauthorized" }, 401);

  const supabase = createServiceClient();
  const { data: profile, error } = await supabase
    .from("profiles")
    .select("username, display_name, avatar_url, bio, onboarding_completed")
    .eq("id", auth.userId)
    .single();

  if (error) return c.json({ error: "Profile not found" }, 404);
  return c.json(profile);
});

const updateProfileSchema = z.object({
  username: z.string().min(3).max(30).regex(/^[a-z0-9_-]+$/).optional(),
  display_name: z.string().min(1).max(100).optional(),
  avatar_url: z.string().url().nullable().optional(),
  bio: z.string().max(500).nullable().optional(),
  onboarding_completed: z.boolean().optional(),
}).strict();

me.patch("/", async (c) => {
  const auth = await requireAuth(c);
  if (!auth) return c.json({ error: "Unauthorized" }, 401);

  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }

  const parsed = updateProfileSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Validation failed", details: parsed.error.flatten().fieldErrors }, 400);

  const updates = parsed.data;
  if (Object.keys(updates).length === 0) return c.json({ error: "No fields to update" }, 400);

  const supabase = createServiceClient();
  const { data: profile, error } = await supabase
    .from("profiles")
    .update(updates)
    .eq("id", auth.userId)
    .select("username, display_name, avatar_url, bio, onboarding_completed")
    .single();

  if (error) {
    if (error.code === "23505") return c.json({ error: "Username already taken" }, 409);
    return c.json({ error: "Failed to update profile" }, 500);
  }

  return c.json(profile);
});

export default me;
