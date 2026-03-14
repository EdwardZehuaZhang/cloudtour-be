import type { Context } from "hono";
import { createServiceClient, createUserClient } from "@cloudtour/db";
import type { Role, Plan } from "@cloudtour/types";

const ROLE_HIERARCHY: Record<Role, number> = {
  viewer: 0,
  editor: 1,
  admin: 2,
  owner: 3,
};

export interface AuthContext {
  userId: string;
  orgId: string;
  role: Role;
  plan: Plan;
  serviceClient: ReturnType<typeof createServiceClient>;
}

export function extractToken(c: Context): string | null {
  const auth = c.req.header("Authorization");
  if (!auth || !auth.startsWith("Bearer ")) return null;
  return auth.slice(7);
}

export async function requireAuth(c: Context): Promise<{ userId: string; token: string } | null> {
  const token = extractToken(c);
  if (!token) return null;

  const userClient = createUserClient(token);
  const { data: { user }, error } = await userClient.auth.getUser();
  if (error || !user) return null;

  return { userId: user.id, token };
}

export async function requireOrgRole(
  c: Context,
  orgId: string,
  minimumRole: Role,
): Promise<AuthContext | null> {
  const authResult = await requireAuth(c);
  if (!authResult) return null;

  const { userId } = authResult;
  const serviceClient = createServiceClient();

  const { data: member, error: memberError } = await serviceClient
    .from("org_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .single();

  if (memberError || !member) return null;

  const memberRole = member.role as Role;
  if (ROLE_HIERARCHY[memberRole] < ROLE_HIERARCHY[minimumRole]) return null;

  const { data: org, error: orgError } = await serviceClient
    .from("organizations")
    .select("plan")
    .eq("id", orgId)
    .single();

  if (orgError || !org) return null;

  return {
    userId,
    orgId,
    role: memberRole,
    plan: org.plan as Plan,
    serviceClient,
  };
}

export function slugify(title: string): string {
  let slug = title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-{2,}/g, "-").replace(/^-|-$/g, "");
  if (!slug) slug = "tour";
  return slug;
}
