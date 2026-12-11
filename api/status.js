import { ensureDatabase, json, isMaintenanceMode } from "../lib/shared.js";
export default async function handler(req, res) {
  try {
    await ensureDatabase();
    return json(res, 200, { maintenance: await isMaintenanceMode() });
  } catch (error) {
    console.error(error);
    return json(res, 500, { error: "Could not load booking status." });
  }
}
