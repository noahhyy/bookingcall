import {
  sql, ensureDatabase, json, readBody, isAdmin, setSession, clearSession,
  sendEmail, escapeHtml, validSlot, isMaintenanceMode
} from "../lib/shared.js";

export default async function handler(req, res) {
  try {
    await ensureDatabase();
    if (req.method === "POST") {
      const body = await readBody(req);
      if (!process.env.ADMIN_PASSWORD || !process.env.SESSION_SECRET) return json(res, 500, { error: "Admin login is not configured." });
      if (String(body.password || "") !== process.env.ADMIN_PASSWORD) return json(res, 401, { error: "Incorrect password." });
      setSession(res);
      return json(res, 200, { ok: true });
    }
    if (req.method === "DELETE") { clearSession(res); return json(res, 200, { ok: true }); }
    if (!isAdmin(req)) return json(res, 401, { error: "Please sign in." });

    if (req.method === "GET") {
      const rows = await sql`SELECT id, name, email, reason, starts_at, duration_minutes, status, created_at FROM bookings ORDER BY starts_at DESC LIMIT 500`;
      return json(res, 200, { bookings: rows, maintenance: await isMaintenanceMode() });
    }
    if (req.method === "PATCH") {
      const body = await readBody(req);
      if (body.action === "maintenance") {
        const enabled = body.enabled === true;
        await sql`INSERT INTO site_settings (key, value) VALUES ('maintenance_mode', ${String(enabled)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
        return json(res, 200, { ok: true, maintenance: enabled });
      }
      const id = String(body.id || "");
      if (!id) return json(res, 400, { error: "Missing booking ID." });
      if (body.action === "reschedule") {
        const startsAt = String(body.startsAt || "");
        if (!validSlot(startsAt)) return json(res, 400, { error: "Choose a weekday time between 9 AM and 5 PM Eastern." });
        const rows = await sql`UPDATE bookings SET starts_at = ${startsAt} WHERE id = ${id} AND status = 'confirmed' RETURNING id, name, email, starts_at`;
        if (!rows.length) return json(res, 404, { error: "Booking not found or already cancelled." });
        const b = rows[0];
        const when = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeStyle: "short", timeZone: process.env.TIME_ZONE || "America/New_York" }).format(new Date(b.starts_at));
        const html = `<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>Your call has been rescheduled</h2><p>Hi ${escapeHtml(b.name)}, James has moved your call to <b>${when}</b>.</p></div>`;
        let emailSent = true;
        try { await sendEmail({ to: b.email, subject: "Your call with James was rescheduled", html }); } catch (mailError) { emailSent = false; console.error("Reschedule email failed:", mailError.message); }
        return json(res, 200, { ok: true, emailSent });
      }
      if (body.action !== "cancel") return json(res, 400, { error: "Choose cancel or reschedule." });
      const rows = await sql`UPDATE bookings SET status = 'cancelled' WHERE id = ${id} AND status = 'confirmed' RETURNING id, name, email, reason, starts_at, duration_minutes`;
      if (!rows.length) return json(res, 404, { error: "Booking not found or already cancelled." });
      const b = rows[0];
      const when = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeStyle: "short", timeZone: process.env.TIME_ZONE || "America/New_York" }).format(new Date(b.starts_at));
      const html = `<div style="font-family:Arial,sans-serif;color:#20202a;line-height:1.6"><h2>Your call has been cancelled</h2><p>Hi ${escapeHtml(b.name)}, James is unable to make your scheduled call.</p><p><b>${when}</b></p><p>Please visit the booking page to choose another time.</p></div>`;
      let emailSent = true;
      try { await sendEmail({ to: b.email, subject: "Your call with James was cancelled", html }); } catch (mailError) { emailSent = false; console.error("Cancellation email failed:", mailError.message); }
      return json(res, 200, { ok: true, emailSent });
    }
    return json(res, 405, { error: "Method not allowed." });
  } catch (error) {
    if (error.code === "23505") return json(res, 409, { error: "That time is already booked. Choose another slot." });
    console.error(error);
    return json(res, 500, { error: "Something went wrong. Please try again." });
  }
}
