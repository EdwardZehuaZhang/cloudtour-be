import { Hono } from "hono";
import { requireAuth } from "../lib/api-utils";
import { createServiceClient } from "@cloudtour/db";

const invite = new Hono();

invite.get("/:token", async (c) => {
  const token = c.req.param("token");
  const supabase = createServiceClient();

  const { data: inv, error } = await supabase
    .from("org_members")
    .select("id, org_id, invited_email, role, user_id")
    .eq("invite_token", token)
    .single();

  if (error || !inv) return c.json({ error: "Invitation not found or expired" }, 404);
  if (inv.user_id !== null) return c.json({ error: "Invitation has already been accepted" }, 410);

  const { data: org } = await supabase.from("organizations").select("name").eq("id", inv.org_id).single();

  return c.json({
    org_name: org?.name ?? "Unknown Organization",
    role: inv.role,
    invited_email: inv.invited_email,
  });
});

invite.post("/:token", async (c) => {
  const token = c.req.param("token");
  const auth = await requireAuth(c);
  if (!auth) return c.json({ error: "Unauthorized" }, 401);

  const supabase = createServiceClient();

  const { data: inv, error: invError } = await supabase
    .from("org_members")
    .select("id, org_id, user_id, invited_email")
    .eq("invite_token", token)
    .single();

  if (invError || !inv) return c.json({ error: "Invitation not found or expired" }, 404);
  if (inv.user_id !== null) return c.json({ error: "Invitation has already been accepted" }, 410);

  const { data: existingMember } = await supabase
    .from("org_members")
    .select("id")
    .eq("org_id", inv.org_id)
    .eq("user_id", auth.userId)
    .single();

  if (existingMember) {
    await supabase.from("org_members").delete().eq("id", inv.id);
    return c.json({ error: "You are already a member of this organization" }, 409);
  }

  const { error: updateError } = await supabase
    .from("org_members")
    .update({ user_id: auth.userId, joined_at: new Date().toISOString(), invite_token: null })
    .eq("id", inv.id);

  if (updateError) return c.json({ error: "Failed to accept invitation" }, 500);
  return c.json({ success: true, org_id: inv.org_id });
});

export default invite;
