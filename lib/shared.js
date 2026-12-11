
import { neon } from "@neondatabase/serverless";
import { createHmac, timingSafeEqual, randomBytes, createHash } from "node:crypto";

export const sql = neon(process.env.DATABASE_URL);

export async function ensureDatabase() {
  await sql`
    CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      starts_at TIMESTAMPTZ NOT NULL UNIQUE,
      duration_minutes INTEGER NOT NULL DEFAULT 30,
      status TEXT NOT NULL DEFAULT 'confirmed',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      manage_token_hash TEXT
    )
  `;

  await sql`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS manage_token_hash TEXT`;
  await sql`CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
  await sql`INSERT INTO site_settings (key, value) VALUES ('maintenance_mode', 'false') ON CONFLICT (key) DO NOTHING`;
}

export function json(res, status, data) {
  res.status(status).setHeader("Content-Type", "application/json").send(JSON.stringify(data));
}

export function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";

    req.on("data", chunk => {
      raw += chunk;
      if (raw.length > 100_000) reject(new Error("Request too large"));
    });

    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });

    req.on("error", reject);
  });
}

function signature(value) {
  return createHmac("sha256", process.env.SESSION_SECRET || "").update(value).digest("hex");
}

export function setSession(res) {
  const expires = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const payload = String(expires);
  const token = `${payload}.${signature(payload)}`;

  res.setHeader(
    "Set-Cookie",
    `booking_admin=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800`
  );
}

export function clearSession(res) {
  res.setHeader(
    "Set-Cookie",
    "booking_admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0"
  );
}

export function isAdmin(req) {
  const cookie = req.headers.cookie || "";
  const match = cookie.match(/(?:^|;\s*)booking_admin=([^;]+)/);

  if (!match || !process.env.SESSION_SECRET) return false;

  const [expires, sig] = decodeURIComponent(match[1]).split(".");

  if (!expires || !sig || Number(expires) < Date.now()) return false;

  const expected = signature(expires);

  try {
    return timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function makeId() {
  return `bk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

export function makeManageToken() {
  return randomBytes(32).toString("base64url");
}

export function hashManageToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

export async function isMaintenanceMode() {
  const rows = await sql`SELECT value FROM site_settings WHERE key = 'maintenance_mode'`;
  return rows[0]?.value === "true";
}

export function getDuration() {
  const n = Number(process.env.CALL_DURATION_MINUTES || 30);
  return Number.isInteger(n) && n >= 15 && n <= 180 ? n : 30;
}

export function localParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short"
  }).formatToParts(date);

  return Object.fromEntries(parts.map(p => [p.type, p.value]));
}

export function validSlot(iso) {
  const date = new Date(iso);

  if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) return false;

  const zone = process.env.TIME_ZONE || "America/New_York";
  const p = localParts(date, zone);
  const minute = Number(p.minute);
  const hour = Number(p.hour);
  const weekday = p.weekday;
  const duration = getDuration();

  const end = new Date(date.getTime() + duration * 60000);
  const e = localParts(end, zone);

  const endTotal = Number(e.hour) * 60 + Number(e.minute);
  const startTotal = hour * 60 + minute;

  return ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(weekday)
    && minute % 30 === 0
    && startTotal >= 9 * 60
    && endTotal <= 17 * 60
    && p.year === e.year
    && p.month === e.month
    && p.day === e.day;
}

let mailTransporter;

export async function sendEmail({ to, subject, html }) {
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_APP_PASSWORD;

  if (!user || !pass) {
    throw new Error("Missing SMTP_USER or SMTP_APP_PASSWORD.");
  }

  if (!mailTransporter) {
    const nodemailer = await import("nodemailer");

    mailTransporter = nodemailer.default.createTransport({
      host: process.env.SMTP_HOST || "smtp.gmail.com",
      port: Number(process.env.SMTP_PORT || 465),
      secure: Number(process.env.SMTP_PORT || 465) === 465,
      auth: {
        user,
        pass: pass.replace(/\s+/g, "")
      },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000
    });
  }

  await mailTransporter.verify();

  const result = await mailTransporter.sendMail({
    from: `"Book a Call with James" <${process.env.FROM_EMAIL || user}>`,
    to,
    replyTo: user,
    subject,
    html
  });

  console.log("Email delivery result:", {
    to,
    messageId: result.messageId,
    accepted: result.accepted,
    rejected: result.rejected
  });

  if (!result.accepted?.length || result.rejected?.length) {
    throw new Error("Gmail did not accept the recipient.");
  }

  return result;
}

export function manageUrl(token) {
  const base = (
    process.env.SITE_URL ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "")
  ).replace(/\/$/, "");

  return `${base}/manage?token=${encodeURIComponent(token)}`;
}

export function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}
