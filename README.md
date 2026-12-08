<!-- ez-banner:start -->
<p align="center">
  <a href="https://edwardzehuazhang.com"><img src=".github/assets/banner.png" alt="Cloudtour Be, by Edward Zhang" width="100%"></a>
</p>
<!-- ez-banner:end -->

# cloudtour-be

Hono API server for CloudTour. Runs on port 3001.

## Setup

```bash
pnpm install
cp .env.example .env
# fill in .env values
pnpm dev
```

## Environment Variables

| Variable | Description |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_ANON_KEY` | Supabase anon/public key |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service role key (bypasses RLS) |
| `STRIPE_SECRET_KEY` | Stripe secret key |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret |
| `STRIPE_PRO_PRICE_ID` | Stripe price ID for Pro plan |
| `STRIPE_ENTERPRISE_PRICE_ID` | Stripe price ID for Enterprise plan |
| `FRONTEND_URL` | Frontend URL for CORS (default: http://localhost:3000) |
| `APP_URL` | App URL for email links |
| `RESEND_API_KEY` | Resend API key for transactional emails |
| `PORT` | Server port (default: 3001) |

## Authentication

All protected routes expect a `Authorization: Bearer <supabase_jwt>` header.
Get the JWT from the Supabase auth session on the frontend.

## Routes

- `GET /api/me` - Get current user profile
- `PATCH /api/me` - Update current user profile
- `GET /api/invite/:token` - Get invite details
- `POST /api/invite/:token` - Accept invite
- `GET /api/tours` - List published tours (public)
- `GET /api/tours/:slug` - Get tour by slug (public)
- `POST /api/tours/:slug/view` - Record tour view (public)
- `GET /api/orgs/:orgId/members` - List org members
- `POST /api/orgs/:orgId/members` - Invite member
- `DELETE /api/orgs/:orgId/members/:memberId` - Remove member
- `GET /api/orgs/:orgId/billing` - Get billing portal URL
- `POST /api/orgs/:orgId/billing` - Create checkout session
- `GET /api/orgs/:orgId/tours` - List org tours
- `POST /api/orgs/:orgId/tours` - Create tour
- `GET /api/orgs/:orgId/tours/:tourId` - Get tour
- `PATCH /api/orgs/:orgId/tours/:tourId` - Update tour
- `DELETE /api/orgs/:orgId/tours/:tourId` - Delete tour
- `POST /api/orgs/:orgId/tours/:tourId/publish` - Publish tour
- `GET/PATCH/DELETE /api/orgs/:orgId/tours/:tourId/floor-plan` - Floor plan
- `POST/PUT /api/orgs/:orgId/tours/:tourId/floor-plan/upload` - Floor plan upload
- `GET/POST /api/orgs/:orgId/tours/:tourId/scenes` - Scenes
- `PATCH/DELETE /api/orgs/:orgId/tours/:tourId/scenes/:sceneId` - Scene
- `POST/PUT/DELETE /api/orgs/:orgId/tours/:tourId/scenes/:sceneId/thumbnail` - Thumbnail
- `POST /api/orgs/:orgId/tours/:tourId/scenes/:sceneId/upload` - Splat upload URL
- `POST /api/orgs/:orgId/tours/:tourId/scenes/:sceneId/upload/confirm` - Confirm upload
- `GET/POST /api/orgs/:orgId/tours/:tourId/scenes/:sceneId/waypoints` - Waypoints
- `PATCH/DELETE /api/orgs/:orgId/tours/:tourId/scenes/:sceneId/waypoints/:id` - Waypoint
- `GET/POST /api/orgs/:orgId/tours/:tourId/scenes/:sceneId/hotspots` - Hotspots
- `PATCH/DELETE /api/orgs/:orgId/tours/:tourId/scenes/:sceneId/hotspots/:id` - Hotspot
- `POST /api/webhooks/stripe` - Stripe webhook handler

## Database Migrations

Migrations are in `packages/db/migrations/`. Run them via the Supabase dashboard or CLI.

<!-- ez-footer:start -->
---

<p align="center">
  <a href="https://edwardzehuazhang.com"><img src=".github/assets/footer.png" alt="Edward Zhang, built in Singapore" width="100%"></a>
</p>

<p align="center">
  <a href="https://edwardzehuazhang.com">Website</a> &nbsp;&middot;&nbsp;
  <a href="https://github.com/EdwardZehuaZhang">GitHub</a> &nbsp;&middot;&nbsp;
  <a href="https://www.kelin.studio">Kelin Studio</a>
</p>

<p align="center">
  <sub>Built by <a href="https://edwardzehuazhang.com">Edward Zhang</a> in Singapore.</sub>
</p>
<!-- ez-footer:end -->
