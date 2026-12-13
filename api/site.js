import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import pg from "pg";
import bcrypt from "bcryptjs";
import sharp from "sharp";
import { put, del } from "@vercel/blob";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 5000 });
const tables = { breeding: "breeding_animals", rabbits: "rabbits", kittens: "kittens" };
const invalid = "Ugyldige oplysninger.";
const random = () => randomBytes(32).toString("hex");
const hash = value => createHash("sha256").update(value).digest("hex");
const bytes = value => Buffer.byteLength(value, "utf8");
const protectedPhoto = value => /^images\/[A-Za-z0-9 _.-]+\.(?:jpe?g|png|webp)$/i.test(value);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => { throw new HttpError(status, message); };
const bad = message => fail(400, message || invalid);
const answer = (status, data, headers = {}) => Response.json(data, {
  status, headers: { "Cache-Control": "no-store", ...headers }
});
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const positiveId = value => {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) > 2147483647) {
    bad("Ugyldigt id.");
  }
  return Number(value);
};

async function transaction(db, work) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function jsonInput(request) {
  const body = await request.text();
  if (bytes(body) > 16384) fail(413, "Anmodningen er for stor.");
  let input;
  try { input = JSON.parse(body); } catch { bad("Ugyldige data."); }
  if (!isObject(input)) bad("Ugyldige data.");
  return input;
}

function sessionCookie(value, secure) {
  return `maja_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=1800${secure ? "; Secure" : ""}`;
}

async function sessionFor(db, request, secure) {
  const match = /(?:^|;\s*)maja_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.get("cookie") || "");
  const now = Date.now();
  await db.query("DELETE FROM sessions WHERE expires_at <= $1", [now]);
  if (match) {
    const result = await db.query(
      "UPDATE sessions SET expires_at = $1 WHERE id_hash = $2 AND expires_at > $3 RETURNING admin_id, csrf",
      [now + 1800000, hash(match[1]), now]
    );
    if (result.rows.length) return { ...result.rows[0], idHash: hash(match[1]), cookie: sessionCookie(match[1], secure) };
  }
  const token = random();
  const csrf = random();
  await db.query("INSERT INTO sessions (id_hash, csrf, expires_at) VALUES ($1, $2, $3)", [hash(token), csrf, now + 1800000]);
  return { admin_id: null, csrf, idHash: hash(token), cookie: sessionCookie(token, secure) };
}

async function rotateSession(client, session, adminId, secure) {
  const token = random();
  const csrf = random();
  await client.query("DELETE FROM sessions WHERE id_hash = $1", [session.idHash]);
  await client.query("INSERT INTO sessions (id_hash, admin_id, csrf, expires_at) VALUES ($1, $2, $3, $4)",
    [hash(token), adminId, csrf, Date.now() + 1800000]);
  return { csrf, cookie: sessionCookie(token, secure) };
}

function requireCsrf(request, session) {
  const provided = request.headers.get("x-csrf-token") || "";
  const expected = Buffer.from(session.csrf);
  const actual = Buffer.from(provided);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    fail(403, "Ugyldig anmodning. Genindlæs siden.");
  }
}
function requireAdmin(session) {
  if (!session.admin_id) fail(401, "Log ind først.");
}

async function attempts(client, key) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
  await client.query("DELETE FROM login_attempts WHERE attempted_at < $1", [Date.now() - 900000]);
  const count = await client.query("SELECT COUNT(*) AS count FROM login_attempts WHERE ip_hash = $1", [key]);
  if (Number(count.rows[0].count) >= 10) return false;
  await client.query("INSERT INTO login_attempts (ip_hash, attempted_at) VALUES ($1, $2)", [key, Date.now()]);
  return true;
}

function pageContent(input, page) {
  const { text, links } = input;
  if (!isObject(text) || !isObject(links) || Object.keys(text).length > 100 || Object.keys(links).length > 4) {
    bad("Ugyldig sidetekst.");
  }
  const contactKeys = ["contact-tagline", "contact-intro", "contact-phone-label", "contact-phone",
    "contact-email-label", "contact-email", "contact-facebook-rabbits-label", "contact-facebook-rabbits",
    "contact-facebook-cats-label", "contact-facebook-cats"];
  for (const [key, value] of Object.entries(text)) {
    const valid = page === "about" ? /^about-(?:tagline|[0-9]{2})$/.test(key) : contactKeys.includes(key);
    if (!valid || typeof value !== "string" || bytes(value) > 4000 || !value.trim()) bad("Kontrollér sidens tekstfelter.");
  }
  for (const [key, value] of Object.entries(links)) {
    if (page !== "contact" || typeof value !== "string" || bytes(value) > 2000) bad("Ugyldigt kontaktlink.");
    let valid = false;
    if (key === "phone") valid = /^tel:\+?[0-9 ()-]{1,40}$/.test(value);
    if (key === "email") valid = /^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    if (key === "facebook-rabbits" || key === "facebook-cats") {
      try { valid = new URL(value).protocol === "https:"; } catch { valid = false; }
    }
    if (!valid) bad("Kontrollér kontaktlinkene. Brug tel:, mailto: eller https://.");
  }
  return JSON.stringify({ text, links });
}

function animalInput(input, table) {
  for (const field of ["name", "breed", "sex", "details", "status", "price"]) {
    if (typeof input[field] !== "string" || bytes(input[field]) > 500) bad();
    input[field] = input[field].trim();
  }
  if ("description" in input) {
    if (typeof input.description !== "string" || bytes(input.description) > 4000) bad("Ugyldig beskrivelse.");
    input.description = input.description.trim();
  }
  const breeds = table === "kittens" ? ["Maine Coon"] : table === "rabbits"
    ? ["Dværgvædder", "Fransk vædder"] : ["Dværgvædder", "Fransk vædder", "Maine Coon"];
  if (!input.name || !breeds.includes(input.breed) || !["Hun", "Han"].includes(input.sex) ||
      !["", "Til salg", "Reserveret", "Solgt"].includes(input.status) ||
      (input.price && !/^\d{1,8}$/.test(input.price))) bad("Kontrollér dyrets oplysninger.");
  if (!Array.isArray(input.photos) || new Set(input.photos).size !== input.photos.length ||
      input.photos.some(photo => typeof photo !== "string" || bytes(photo) > 2000)) bad("Ugyldige billeder.");
  if ("parents" in input) {
    if (table === "breeding_animals" || !isObject(input.parents) ||
        Object.keys(input.parents).sort().join(",") !== "father,mother") bad("Ugyldige forældreoplysninger.");
    for (const role of ["mother", "father"]) {
      const parent = input.parents[role];
      if (parent === null) continue;
      if (!isObject(parent) || !("breeding_id" in parent) || typeof parent.name !== "string" ||
          bytes(parent.name) > 500 || typeof parent.image !== "string" || bytes(parent.image) > 2000) {
        bad("Ugyldige forældreoplysninger.");
      }
      if (parent.breeding_id !== null && parent.breeding_id !== "") parent.breeding_id = positiveId(parent.breeding_id);
    }
  }
}

async function photoPaths(client, table, id) {
  const photos = await client.query(`SELECT path FROM ${table}_photos WHERE animal_id = $1
    UNION SELECT image AS path FROM ${table} WHERE id = $1 AND image <> ''`, [id]);
  const parents = table === "breeding_animals" ? { rows: [] }
    : await client.query(`SELECT image AS path FROM ${table}_parents WHERE animal_id = $1 AND image <> ''`, [id]);
  return { photos: photos.rows.map(row => row.path), parents: parents.rows.map(row => row.path) };
}

async function validatePhoto(client, path, originals) {
  if (protectedPhoto(path)) {
    if (!originals.includes(path)) bad("Ugyldigt billede.");
    return;
  }
  const result = await client.query("SELECT protected, deleting FROM uploads WHERE path = $1", [path]);
  if (!result.rows.length || result.rows[0].deleting || (result.rows[0].protected && !originals.includes(path))) bad("Ugyldigt billede.");
}

async function cleanupPhotos(db, paths, deleteBlob) {
  try {
    for (const path of new Set(paths)) {
      if (!path || protectedPhoto(path)) continue;
      const shouldDelete = await transaction(db, async client => {
        await client.query("SELECT pg_advisory_xact_lock(5276801)");
        const refs = await client.query(`SELECT 1 FROM breeding_animals_photos WHERE path = $1
          UNION ALL SELECT 1 FROM rabbits_photos WHERE path = $1 UNION ALL SELECT 1 FROM kittens_photos WHERE path = $1
          UNION ALL SELECT 1 FROM breeding_animals WHERE image = $1 UNION ALL SELECT 1 FROM rabbits WHERE image = $1
          UNION ALL SELECT 1 FROM kittens WHERE image = $1 UNION ALL SELECT 1 FROM rabbits_parents WHERE image = $1
          UNION ALL SELECT 1 FROM kittens_parents WHERE image = $1 LIMIT 1`, [path]);
        if (refs.rows.length) return false;
        const stored = await client.query("SELECT protected, deleting FROM uploads WHERE path = $1", [path]);
        if (!stored.rows.length) throw new Error("Unrecognized uploaded image during cleanup.");
        if (stored.rows[0].protected || stored.rows[0].deleting) return false;
        await client.query("UPDATE uploads SET deleting = TRUE WHERE path = $1", [path]);
        return true;
      });
      if (shouldDelete) {
        await deleteBlob(path);
        await db.query("DELETE FROM uploads WHERE path = $1 AND deleting = TRUE", [path]);
      }
    }
    return true;
  } catch (error) {
    console.error("Image cleanup failed:", error);
    return false;
  }
}

async function getAnimals(client, table, id) {
  const where = id ? " WHERE id = $1" : "";
  const args = id ? [id] : [];
  const { rows } = await client.query(`SELECT id, name, breed, sex, details, description, status, price, image, updated_at FROM ${table}${where} ORDER BY id`, args);
  if (id && !rows.length) fail(404, "Dyret blev ikke fundet.");
  const photos = await client.query(`SELECT animal_id, path FROM ${table}_photos${id ? " WHERE animal_id = $1" : ""} ORDER BY animal_id, position`, args);
  const parents = table === "breeding_animals" ? { rows: [] } : await client.query(
    `SELECT animal_id, role, breeding_id, name, image FROM ${table}_parents${id ? " WHERE animal_id = $1" : ""}`, args);
  for (const animal of rows) {
    animal.photos = photos.rows.filter(photo => photo.animal_id === animal.id).map(photo => photo.path);
    if (table !== "breeding_animals") {
      animal.parents = { mother: null, father: null };
      for (const parent of parents.rows.filter(item => item.animal_id === animal.id)) {
        animal.parents[parent.role] = { breeding_id: parent.breeding_id, name: parent.name, image: parent.image };
      }
    }
  }
  return rows;
}

async function saveAnimal(db, table, method, input) {
  const id = method === "POST" ? null : positiveId(input.id);
  if (method !== "DELETE") animalInput(input, table);
  return transaction(db, async client => {
    await client.query("SELECT pg_advisory_xact_lock(5276801)");
    const existing = id ? await photoPaths(client, table, id) : { photos: [], parents: [] };
    if (id) {
      const found = await client.query(`SELECT id FROM ${table} WHERE id = $1`, [id]);
      if (!found.rows.length) fail(404, "Dyret blev ikke fundet.");
    }
    if (method === "DELETE") {
      await client.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
      return [...existing.photos, ...existing.parents];
    }
    for (const path of input.photos) await validatePhoto(client, path, existing.photos);
    const parents = [];
    if (input.parents) {
      for (const role of ["mother", "father"]) {
        const parent = input.parents[role];
        if (!parent) continue;
        if (parent.breeding_id) {
          const found = await client.query("SELECT id, name, breed, sex, image FROM breeding_animals WHERE id = $1", [parent.breeding_id]);
          const breeding = found.rows[0];
          if (!breeding || (table === "kittens") !== (breeding.breed === "Maine Coon") ||
              breeding.sex !== (role === "mother" ? "Hun" : "Han")) bad("Den valgte forælder er ugyldig.");
          parents.push([role, breeding.id, breeding.name, breeding.image]);
        } else {
          if (parent.image) await validatePhoto(client, parent.image, existing.parents);
          parents.push([role, null, parent.name.trim(), parent.image]);
        }
      }
    }
    const values = [input.name, input.breed, input.sex, input.details, input.status, input.price,
      input.photos[0] || "", new Date().toISOString().slice(0, 10)];
    let savedId = id;
    if (method === "POST") {
      const result = await client.query(`INSERT INTO ${table} (name, breed, sex, details, status, price, image, updated_at, description)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [...values, input.description || ""]);
      savedId = result.rows[0].id;
    } else {
      const description = "description" in input ? input.description : null;
      await client.query(`UPDATE ${table} SET name=$1, breed=$2, sex=$3, details=$4, status=$5, price=$6,
        image=$7, updated_at=$8, description=COALESCE($9, description) WHERE id=$10`, [...values, description, id]);
    }
    await client.query(`DELETE FROM ${table}_photos WHERE animal_id = $1`, [savedId]);
    for (const [position, path] of input.photos.entries()) {
      await client.query(`INSERT INTO ${table}_photos (animal_id, position, path) VALUES ($1,$2,$3)`, [savedId, position, path]);
    }
    if (input.parents) {
      await client.query(`DELETE FROM ${table}_parents WHERE animal_id = $1`, [savedId]);
      for (const [role, breedingId, name, image] of parents) {
        await client.query(`INSERT INTO ${table}_parents (animal_id, role, breeding_id, name, image) VALUES ($1,$2,$3,$4,$5)`,
          [savedId, role, breedingId, name, image]);
      }
    }
    if (table === "breeding_animals") {
      for (const child of ["rabbits", "kittens"]) {
        await client.query(`UPDATE ${child}_parents SET name = $1, image = $2 WHERE breeding_id = $3`,
          [input.name, input.photos[0] || "", savedId]);
      }
    }
    return [...existing.photos.filter(path => !input.photos.includes(path)), ...(input.parents ? existing.parents : [])];
  });
}

export function createHandler({ db = pool, uploadBlob = put, deleteBlob = del } = {}) {
  return async request => {
    let session;
    try {
      if (!process.env.DATABASE_URL && db === pool) throw new Error("DATABASE_URL is not configured.");
      const url = new URL(request.url);
      const action = url.searchParams.get("action") || "animals";
      const method = request.method;
      const secure = url.protocol === "https:";
      const publicRead = method === "GET" && (action === "animals" || action === "page-content");
      if (!publicRead) session = await sessionFor(db, request, secure);
      const respond = (status, data) => answer(status, data, session?.cookie ? { "Set-Cookie": session.cookie } : {});
      if (action === "session" && method === "GET") return respond(200, { authenticated: !!session.admin_id, csrf: session.csrf });
      if (action === "login" && method === "POST") {
        requireCsrf(request, session);
        if (!secure && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) fail(403, "Login kræver HTTPS.");
        const input = await jsonInput(request);
        const username = typeof input.username === "string" ? input.username.trim() : "";
        const password = typeof input.password === "string" ? input.password : "";
        if (bytes(username) > 100 || bytes(password) > 1024) bad("Ugyldigt login.");
        const ip = request.headers.get("x-vercel-forwarded-for") || "unknown";
        const key = hash(ip);
        const result = await transaction(db, async client => {
          if (!await attempts(client, key)) return { status: 429, message: "For mange loginforsøg. Prøv igen om 15 minutter." };
          const found = await client.query("SELECT id, password_hash FROM admins WHERE username = $1", [username]);
          const admin = found.rows[0];
          const passwordHash = (admin?.password_hash || "$2y$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2uheWG/igi.").replace(/^\$2y\$/, "$2b$");
          const valid = await bcrypt.compare(password, passwordHash);
          if (!admin || !valid) return { status: 401, message: "Forkert brugernavn eller adgangskode." };
          await client.query("DELETE FROM login_attempts WHERE ip_hash = $1", [key]);
          return { status: 200, ...await rotateSession(client, session, admin.id, secure) };
        });
        if (result.status !== 200) fail(result.status, result.message);
        session.cookie = result.cookie;
        return respond(200, { csrf: result.csrf });
      }
      if (action === "logout" && method === "POST") {
        requireCsrf(request, session);
        await db.query("DELETE FROM sessions WHERE id_hash = $1", [session.idHash]);
        session.cookie = "maja_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" + (secure ? "; Secure" : "");
        return respond(200, { ok: true });
      }
      if (action === "change-password" && method === "POST") {
        requireAdmin(session); requireCsrf(request, session);
        const input = await jsonInput(request);
        if (typeof input.currentPassword !== "string" || bytes(input.currentPassword) > 1024 ||
            typeof input.newPassword !== "string" || bytes(input.newPassword) < 12 || bytes(input.newPassword) > 72) {
          bad("Den nye adgangskode skal være mellem 12 og 72 bytes.");
        }
        const key = hash(`password-change:${session.admin_id}:${request.headers.get("x-vercel-forwarded-for") || "unknown"}`);
        const result = await transaction(db, async client => {
          if (!await attempts(client, key)) return { status: 429, message: "For mange forsøg. Prøv igen om 15 minutter." };
          const found = await client.query("SELECT password_hash FROM admins WHERE id = $1", [session.admin_id]);
          if (!found.rows[0] || !await bcrypt.compare(input.currentPassword, found.rows[0].password_hash.replace(/^\$2y\$/, "$2b$"))) {
            return { status: 401, message: "Den nuværende adgangskode er forkert." };
          }
          await client.query("UPDATE admins SET password_hash = $1 WHERE id = $2", [await bcrypt.hash(input.newPassword, 10), session.admin_id]);
          await client.query("DELETE FROM login_attempts WHERE ip_hash = $1", [key]);
          return { status: 200, ...await rotateSession(client, session, session.admin_id, secure) };
        });
        if (result.status !== 200) fail(result.status, result.message);
        session.cookie = result.cookie;
        return respond(200, { csrf: result.csrf });
      }
      if (action === "page-content") {
        const page = url.searchParams.get("page");
        if (!["about", "contact"].includes(page)) bad("Ugyldig side.");
        if (method === "GET") {
          const result = await db.query("SELECT content FROM page_content WHERE page = $1", [page]);
          return respond(200, result.rows.length ? JSON.parse(result.rows[0].content) : { text: {}, links: {} });
        }
        if (method !== "PUT") fail(405, "Metoden understøttes ikke.");
        requireAdmin(session); requireCsrf(request, session);
        const content = pageContent(await jsonInput(request), page);
        await db.query("INSERT INTO page_content (page, content) VALUES ($1,$2) ON CONFLICT(page) DO UPDATE SET content = excluded.content", [page, content]);
        return respond(200, { ok: true });
      }
      if (action === "upload" && method === "POST") {
        requireAdmin(session); requireCsrf(request, session);
        const form = await request.formData();
        const file = form.get("image");
        if (!(file instanceof File) || file.size > 5 * 1024 * 1024 || !file.size) bad("Vælg et billede på højst 5 MB.");
        const buffer = Buffer.from(await file.arrayBuffer());
        let image, metadata;
        try {
          image = sharp(buffer, { limitInputPixels: 20000000, failOn: "error" });
          metadata = await image.metadata();
          if (!["jpeg", "png", "webp"].includes(metadata.format) || !metadata.width || !metadata.height ||
              metadata.width * metadata.height > 20000000 || (metadata.pages || 1) !== 1) bad("Ugyldigt billede eller billedet er for stort.");
        } catch (error) {
          if (error instanceof HttpError) throw error;
          bad("Brug et gyldigt JPEG-, PNG- eller WebP-billede på højst 20 megapixel.");
        }
        let png;
        try { png = await image.rotate().png().toBuffer(); }
        catch { bad("Brug et gyldigt JPEG-, PNG- eller WebP-billede."); }
        const blob = await uploadBlob(`uploads/${random()}.png`, png, { access: "public", contentType: "image/png", addRandomSuffix: false });
        try { await db.query("INSERT INTO uploads (path) VALUES ($1)", [blob.url]); }
        catch (error) {
          try { await deleteBlob(blob.url); } catch (cleanupError) { console.error("Failed to remove unregistered image:", cleanupError); }
          throw error;
        }
        return respond(201, { path: blob.url });
      }
      if (action !== "animals") fail(404, "Ikke fundet.");
      const type = url.searchParams.get("type");
      if (!Object.hasOwn(tables, type)) bad("Ugyldig dyretype.");
      const table = tables[type];
      if (method === "GET") {
        const id = url.searchParams.has("id") ? positiveId(url.searchParams.get("id")) : null;
        return respond(200, { animals: await getAnimals(db, table, id) });
      }
      requireAdmin(session); requireCsrf(request, session);
      if (!["POST", "PUT", "DELETE"].includes(method)) fail(405, "Metoden understøttes ikke.");
      const removed = await saveAnimal(db, table, method, await jsonInput(request));
      const result = { ok: true };
      if (!await cleanupPhotos(db, removed, deleteBlob)) result.warning = method === "DELETE"
        ? "Dyret er slettet, men nogle billedfiler kunne ikke fjernes. Kontakt administratoren."
        : "Dyret er gemt, men nogle billedfiler kunne ikke fjernes. Kontakt administratoren.";
      return respond(method === "POST" ? 201 : 200, result);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error("API error:", error);
      return answer(error instanceof HttpError ? error.status : 500,
        { error: error instanceof HttpError ? error.message : "Der opstod en serverfejl. Prøv igen senere." },
        session?.cookie ? { "Set-Cookie": session.cookie } : {});
    }
  };
}

export default { fetch: createHandler() };
