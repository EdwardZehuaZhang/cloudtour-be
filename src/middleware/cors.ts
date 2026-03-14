import { cors } from "hono/cors";

const frontendUrl = process.env.FRONTEND_URL ?? "http://localhost:3000";

export const corsMiddleware = cors({
  origin: [frontendUrl, "http://localhost:3000", "http://localhost:3001"],
  allowHeaders: ["Content-Type", "Authorization"],
  allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  credentials: true,
});
