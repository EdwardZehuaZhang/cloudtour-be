import type { MiddlewareHandler } from "hono";
import { createHTTPException } from "hono/http-exception";
import { requireAuth } from "../lib/api-utils";

export const authMiddleware: MiddlewareHandler = async (c, next) => {
  const result = await requireAuth(c);
  if (!result) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  c.set("userId", result.userId);
  c.set("token", result.token);
  await next();
};
