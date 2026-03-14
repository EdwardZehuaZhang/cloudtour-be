import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { corsMiddleware } from "./middleware/cors";
import { checkRateLimit } from "./middleware/rate-limit";
import meRoutes from "./routes/me";
import inviteRoutes from "./routes/invite";
import toursRoutes from "./routes/tours";
import orgsRoutes from "./routes/orgs";
import webhooksRoutes from "./routes/webhooks";

const app = new Hono();

// Global middleware
app.use("*", corsMiddleware);

// Global rate limiting (100 req/min per IP)
app.use("*", async (c, next) => {
  const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? c.req.header("x-real-ip") ?? "unknown";
  const result = checkRateLimit(`global:${ip}`, 100, 60_000);
  c.header("X-RateLimit-Limit", String(result.limit));
  c.header("X-RateLimit-Remaining", String(result.remaining));
  if (!result.allowed) {
    return c.json({ error: "Too many requests" }, 429);
  }
  await next();
});

// Health check
app.get("/", (c) => c.json({ status: "ok", service: "cloudtour-be" }));
app.get("/health", (c) => c.json({ status: "ok" }));

// Routes
app.route("/api/me", meRoutes);
app.route("/api/invite", inviteRoutes);
app.route("/api/tours", toursRoutes);
app.route("/api/orgs", orgsRoutes);
app.route("/api/webhooks", webhooksRoutes);

const PORT = parseInt(process.env.PORT ?? "3001", 10);

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`cloudtour-be running on http://localhost:${info.port}`);
});
