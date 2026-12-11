import { sql, ensureDatabase, json, readBody, hashManageToken, validSlot, getDuration, sendEmail, escapeHtml } from "../lib/shared.js";

export default async function handler(req, res) {
  try {
    await ensureDatabase();
    const token = String(req.query.token || "");
    if (token.length < 30) return json(res, 400, { error: "This management link is invalid." });
    const rows = await sql`SELECT id, name, email, reason, starts_at, duration_minutes, status FROM bookings WHERE manage_token_hash = ${hashManageToken(token)} LIMIT 1`;
    if (!rows.length) return json(res, 404, { error: "This management link is invalid or has expired." });
    const booking = rows[0];
    if (req.method === "GET") return json(res, 200, { booking });
    if (req.method !== "POST") return json(res, 405, { error: "Method not allowed." });
    const body = await readBody(req);
    if (booking.status !== "confirmed") return json(res, 409, { error: "This booking is no longer active." });
    const action = String(body.action || "");
    const whenText = value => new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeStyle: "short", timeZone: process.env.TIME_ZONE || "America/New_York" }).format(new Date(value));
    if (action === "cancel") {
      const changed = await sql`UPDATE bookings SET status = 'cancelled' WHERE id = ${booking.id} AND status = 'confirmed' RETURNING id`;
      if (!changed.length) return json(res, 409, { error: "This booking has already been changed." });
      const html = `<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>Your call has been cancelled</h2><p>Hi ${escapeHtml(booking.name)}, your call with James on ${whenText(booking.starts_at)} has been cancelled.</p></div>`;
      let emailSent = true;
      try { await sendEmail({ to: booking.email, subject: "Your call with James was cancelled", html }); } catch (mailError) { emailSent = false; console.error("Cancellation email failed:", mailError.message); }
      return json(res, 200, { ok: true, emailSent, message: emailSent ? "Your call has been cancelled." : "Your call is cancelled, but the email notification could not be sent." });
    }
    if (action === "reschedule") {
      const startsAt = String(body.startsAt || "");
      if (!validSlot(startsAt)) return json(res, 400, { error: "Choose an available weekday time between 9 AM and 5 PM Eastern." });
      const changed = await sql`UPDATE bookings SET starts_at = ${startsAt} WHERE id = ${booking.id} AND status = 'confirmed' RETURNING starts_at`;
      if (!changed.length) return json(res, 409, { error: "This booking has already been changed." });
      const when = whenText(changed[0].starts_at);
      const html = `<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>Your call has been rescheduled</h2><p>Hi ${escapeHtml(booking.name)}, your call with James is now scheduled for <b>${when}</b>.</p></div>`;
      let emailSent = true;
      try { await sendEmail({ to: booking.email, subject: "Your call with James was rescheduled", html }); } catch (mailError) { emailSent = false; console.error("Reschedule email failed:", mailError.message); }
      return json(res, 200, { ok: true, emailSent, message: emailSent ? "Your call has been rescheduled." : "Your call is rescheduled, but the email notification could not be sent.", when, startsAt: new Date(changed[0].starts_at).toISOString() });
    }
    return json(res, 400, { error: "Choose cancel or reschedule." });
  } catch (error) {
    if (error.code === "23505") return json(res, 409, { error: "That time was just booked. Please choose another time." });
    console.error(error);
    return json(res, 500, { error: "Something went wrong. Please try again." });
  }
}
