import {
  sql, ensureDatabase, json, readBody, isAdmin, setSession, clearSession,
  sendEmail, escapeHtml
} from "../lib/shared.js";

export default async function handler(req, res) {
  try {
    await ensureDatabase();

    if (req.method === "POST") {
      const body = await readBody(req);
      if (!process.env.ADMIN_PASSWORD || !process.env.SESSION_SECRET) {
        return json(res, 500, { error: "Admin login is not configured." });
      }
      if (String(body.password || "") !== process.env.ADMIN_PASSWORD) {
        return json(res, 401, { error: "Incorrect password." });
      }
      setSession(res);
      return json(res, 200, { ok: true });
    }

    if (req.method === "DELETE") {
      clearSession(res);
      return json(res, 200, { ok: true });
    }

    if (!isAdmin(req)) return json(res, 401, { error: "Please sign in." });

    if (req.method === "GET") {
      const rows = await sql`
        SELECT id, name, email, reason, starts_at, duration_minutes, status, created_at
        FROM bookings ORDER BY starts_at DESC LIMIT 500
      `;
      return json(res, 200, { bookings: rows });
    }

    if (req.method === "PATCH") {
      const body = await readBody(req);
      const id = String(body.id || "");
      if (!id) return json(res, 400, { error: "Missing booking ID." });
      const rows = await sql`
        UPDATE bookings SET status = 'cancelled'
        WHERE id = ${id} AND status = 'confirmed'
        RETURNING id, name, email, reason, starts_at, duration_minutes
      `;
      if (!rows.length) return json(res, 404, { error: "Booking not found or already cancelled." });
      const b = rows[0];
      const when = new Intl.DateTimeFormat("en-US", {
        dateStyle: "full", timeStyle: "short", timeZone: process.env.TIME_ZONE || "America/New_York"
      }).format(new Date(b.starts_at));
      const html = `<div style="font-family:Arial,sans-serif;color:#20202a;line-height:1.6"><h2>Your call has been cancelled</h2><p>Hi ${escapeHtml(b.name)}, James is unable to make your scheduled call.</p><p><b>${when}</b></p><p>Please visit the booking page to choose another time.</p></div>`;
      const adminHtml = `<div style="font-family:Arial,sans-serif;color:#20202a;line-height:1.6"><h2>Booking cancelled</h2><p>${escapeHtml(b.name)} · ${escapeHtml(b.email)}</p><p>${when}</p></div>`;
      await Promise.allSettled([
        sendEmail({ to: b.email, subject: "Your call with James was cancelled", html }),
        sendEmail({ to: process.env.ADMIN_EMAIL || "cloutixmanagement@gmail.com", subject: `Booking cancelled: ${b.name}`, html: adminHtml })
      ]);
      return json(res, 200, { ok: true });
    }

    return json(res, 405, { error: "Method not allowed." });
  } catch (error) {
    console.error(error);
    return json(res, 500, { error: "Something went wrong. Please try again." });
  }
}
