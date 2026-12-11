import {
  sql, ensureDatabase, json, readBody, makeId, getDuration, validSlot,
  localParts, sendEmail, escapeHtml, makeManageToken, hashManageToken,
  manageUrl, isMaintenanceMode
} from "../lib/shared.js";

export default async function handler(req, res) {
  try {
    await ensureDatabase();
    if (req.method === "GET") {
      const date = String(req.query.date || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(res, 400, { error: "Choose a valid date." });
      if (await isMaintenanceMode()) return json(res, 503, { error: "Booking is temporarily unavailable while the site is under maintenance.", maintenance: true });
      const rows = await sql`SELECT starts_at FROM bookings WHERE status = 'confirmed' AND (starts_at AT TIME ZONE ${process.env.TIME_ZONE || "America/New_York"})::date = ${date}::date`;
      return json(res, 200, { booked: rows.map(r => new Date(r.starts_at).toISOString()), duration: getDuration(), timeZone: process.env.TIME_ZONE || "America/New_York" });
    }
    if (req.method !== "POST") return json(res, 405, { error: "Method not allowed." });
    if (await isMaintenanceMode()) return json(res, 503, { error: "Booking is temporarily unavailable while the site is under maintenance." });
    const body = await readBody(req);
    const name = String(body.name || "").trim().slice(0, 100);
    const email = String(body.email || "").trim().slice(0, 254);
    const reason = String(body.reason || "").trim().slice(0, 1000);
    const startsAt = String(body.startsAt || "");
    if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { error: "Enter your name and a valid email address." });
    if (!validSlot(startsAt)) return json(res, 400, { error: "That time is unavailable. Please choose another slot." });

    const id = makeId(), duration = getDuration(), manageToken = makeManageToken();
    let rows;
    try {
      rows = await sql`INSERT INTO bookings (id, name, email, reason, starts_at, duration_minutes, manage_token_hash) VALUES (${id}, ${name}, ${email}, ${reason}, ${startsAt}, ${duration}, ${hashManageToken(manageToken)}) RETURNING id, name, email, reason, starts_at, duration_minutes, status`;
    } catch (e) {
      if (String(e.message || "").includes("unique") || e.code === "23505") return json(res, 409, { error: "That time was just booked. Please choose another slot." });
      throw e;
    }

    const b = rows[0], date = new Date(b.starts_at);
    const when = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeStyle: "short", timeZone: process.env.TIME_ZONE || "America/New_York" }).format(date);
    const safeName = escapeHtml(name), safeReason = escapeHtml(reason || "No details provided.");
    const adminEmail = process.env.ADMIN_EMAIL || "cloutixmanagement@gmail.com";
    const url = manageUrl(manageToken);
    const manageBlock = `<p style="margin-top:24px"><a href="${url}" style="display:inline-block;padding:12px 18px;background:#7967e8;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Manage your booking</a></p><p style="font-size:12px;color:#666">Use this secure link to cancel or reschedule your call.</p>`;
    const customerHtml = `<div style="font-family:Arial,sans-serif;color:#20202a;line-height:1.6"><h2>Your call is confirmed</h2><p>Hi ${safeName}, your call with James is booked.</p><p><b>${when}</b><br>${duration} minutes</p><p>Reason: ${safeReason}</p>${manageBlock}</div>`;
    const adminHtml = `<div style="font-family:Arial,sans-serif;color:#20202a;line-height:1.6"><h2>New call booking</h2><p><b>${safeName}</b> booked a call.</p><p>${when} · ${duration} minutes</p><p>Email: ${escapeHtml(email)}</p><p>Reason: ${safeReason}</p><p><a href="${(process.env.SITE_URL || "").replace(/\/$/, "")}/admin">Open admin dashboard</a></p></div>`;
    const mailResults = await Promise.allSettled([
      sendEmail({ to: email, subject: "Your call with James is confirmed", html: customerHtml }),
      sendEmail({ to: adminEmail, subject: `New call booking: ${name}`, html: adminHtml })
    ]);
    const failed = mailResults.filter(x => x.status === "rejected");
    if (failed.length) console.error("Booking email delivery failed:", failed.map(x => x.reason?.message || "Unknown mail error"));
    return json(res, 201, { booking: { id, when, duration }, message: "Your call is booked.", emailSent: failed.length === 0, emailWarning: failed.length ? "Your booking is saved, but one or more emails could not be sent. The organizer can follow up." : undefined });
  } catch (error) {
    console.error(error);
    return json(res, 500, { error: "Something went wrong. Please try again." });
  }
}
