import { Resend } from "resend";

let _resend: Resend | null = null;
function getResend(): Resend {
  if (!_resend) _resend = new Resend(process.env.RESEND_API_KEY);
  return _resend;
}

const APP_URL = process.env.APP_URL ?? "http://localhost:3000";
const FROM = "CloudTour <noreply@cloudtour.app>";

function emailWrapper(content: string): string {
  return `
    <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; background-color: #f8f6f3;">
      ${content}
      <hr style="border: none; border-top: 1px solid #e5e0db; margin: 32px 0;" />
      <p style="color: #8a8580; font-size: 12px;">CloudTour &mdash; Spatial tours for the places worth remembering.</p>
    </div>
  `;
}

function ctaButton(text: string, href: string): string {
  return `
    <div style="margin: 32px 0; text-align: center;">
      <a href="${href}" style="display: inline-block; padding: 12px 32px; background-color: #2b2d7a; color: #ffffff; text-decoration: none; border-radius: 8px; font-size: 16px; font-weight: 500;">${text}</a>
    </div>
  `;
}

export async function sendWelcomeEmail({ to, displayName }: { to: string; displayName: string }) {
  await getResend().emails.send({
    from: FROM, to,
    subject: "Welcome to CloudTour",
    html: emailWrapper(`
      <h1 style="color: #3a3530; font-size: 24px; margin-bottom: 16px;">Welcome to CloudTour, ${displayName}!</h1>
      <p style="color: #5a5550; font-size: 16px; line-height: 1.6;">Your account is ready.</p>
      ${ctaButton("Go to Dashboard", `${APP_URL}/dashboard`)}
    `),
  });
}

export async function sendTourPublishedEmail({ to, tourTitle, tourSlug }: { to: string; tourTitle: string; tourSlug: string }) {
  const tourUrl = `${APP_URL}/tours/${tourSlug}`;
  await getResend().emails.send({
    from: FROM, to,
    subject: `Your tour "${tourTitle}" is now live!`,
    html: emailWrapper(`
      <h1 style="color: #3a3530; font-size: 24px; margin-bottom: 16px;">Your tour is live!</h1>
      <p style="color: #5a5550; font-size: 16px; line-height: 1.6;"><strong>${tourTitle}</strong> has been published.</p>
      ${ctaButton("View Your Tour", tourUrl)}
    `),
  });
}

export async function sendInviteEmail({ to, orgName, inviteToken, role }: { to: string; orgName: string; inviteToken: string; role: string }) {
  const inviteUrl = `${APP_URL}/invite/${inviteToken}`;
  await getResend().emails.send({
    from: FROM, to,
    subject: `You have been invited to join ${orgName} on CloudTour`,
    html: emailWrapper(`
      <h1 style="color: #3a3530; font-size: 24px; margin-bottom: 16px;">Join ${orgName} on CloudTour</h1>
      <p style="color: #5a5550; font-size: 16px; line-height: 1.6;">You have been invited as a <strong>${role}</strong>.</p>
      ${ctaButton("Accept Invitation", inviteUrl)}
    `),
  });
}
