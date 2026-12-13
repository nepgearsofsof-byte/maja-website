import { DatabaseSync } from "node:sqlite";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { put, del } from "@vercel/blob";

export async function migrate(databasePath, sitePath, { pool, uploadBlob = put, deleteBlob = del }) {
  const source = new DatabaseSync(databasePath, { readOnly: true });
  let client;
  const uploaded = [];
  let committed = false;
  let transactionStarted = false;
  let commitStarted = false;
  try {
    client = await pool.connect();
    const root = await realpath(sitePath);
    const sql = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
    if ((await client.query("SELECT to_regclass('admins') AS name")).rows[0].name) {
      throw new Error("The target database already contains an admins table; migration will not overwrite it.");
    }
    source.exec("BEGIN");
    const tables = ["admins", "breeding_animals", "rabbits", "kittens",
      "breeding_animals_photos", "rabbits_photos", "kittens_photos", "rabbits_parents", "kittens_parents", "page_content"];
    const data = Object.fromEntries(tables.map(table => [table, source.prepare(`SELECT * FROM ${table}`).all()]));
    const photos = new Map();
    for (const table of ["breeding_animals", "rabbits", "kittens", "rabbits_parents", "kittens_parents"]) {
      for (const row of data[table]) {
        if (row.image) photos.set(row.image, null);
      }
    }
    for (const table of ["breeding_animals_photos", "rabbits_photos", "kittens_photos"]) {
      for (const row of data[table]) photos.set(row.path, null);
    }
    for (const photo of photos.keys()) {
      const isUpload = /^images\/uploads\/[a-f0-9]{32}\.png$/.test(photo);
      const isOriginal = /^images\/[A-Za-z0-9 _.-]+\.(?:jpe?g|png|webp)$/i.test(photo);
      if (!isUpload && !isOriginal) throw new Error(`Invalid photo path: ${photo}`);
      const file = await realpath(path.join(root, ...photo.split("/")));
      const directory = await realpath(path.join(root, "images", ...(isUpload ? ["uploads"] : [])));
      if (path.dirname(file) !== directory) throw new Error(`Photo escapes its directory: ${photo}`);
      const extension = path.extname(photo).toLowerCase();
      const contentType = extension === ".png" ? "image/png" : extension === ".webp" ? "image/webp" : "image/jpeg";
      const blob = await uploadBlob(`uploads/${randomBytes(32).toString("hex")}${extension}`, await readFile(file),
        { access: "public", contentType, addRandomSuffix: false });
      uploaded.push(blob.url);
      photos.set(photo, { url: blob.url, protected: isOriginal });
    }
    const columns = {
      admins: ["id", "username", "password_hash"],
      breeding_animals: ["id", "name", "breed", "sex", "details", "description", "status", "price", "image", "updated_at"],
      rabbits: ["id", "name", "breed", "sex", "details", "description", "status", "price", "image", "updated_at"],
      kittens: ["id", "name", "breed", "sex", "details", "description", "status", "price", "image", "updated_at"],
      breeding_animals_photos: ["animal_id", "position", "path"],
      rabbits_photos: ["animal_id", "position", "path"],
      kittens_photos: ["animal_id", "position", "path"],
      rabbits_parents: ["animal_id", "role", "breeding_id", "name", "image"],
      kittens_parents: ["animal_id", "role", "breeding_id", "name", "image"],
      page_content: ["page", "content"]
    };
    await client.query("BEGIN");
    transactionStarted = true;
    await client.query(sql);
    for (const photo of photos.values()) {
      await client.query("INSERT INTO uploads (path, protected) VALUES ($1,$2)", [photo.url, photo.protected]);
    }
    for (const table of tables) {
      const fields = columns[table];
      const statement = `INSERT INTO ${table} (${fields.join(",")}) VALUES (${fields.map((_, i) => `$${i + 1}`).join(",")})`;
      for (const row of data[table]) {
        const values = fields.map(field => {
          if (!(field in row)) throw new Error(`Missing ${table}.${field}; run the SQLite migrations first.`);
          return (field === "path" || field === "image") && photos.has(row[field]) ? photos.get(row[field]).url : row[field];
        });
        await client.query(statement, values);
      }
    }
    for (const table of ["admins", "breeding_animals", "rabbits", "kittens"]) {
      await client.query(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM ${table}`);
    }
    commitStarted = true;
    await client.query("COMMIT");
    committed = true;
    source.exec("COMMIT");
    return { admins: data.admins.length, animals: data.breeding_animals.length + data.rabbits.length + data.kittens.length,
      photos: uploaded.length, pages: data.page_content.length };
  } catch (error) {
    if (!committed) {
      if (transactionStarted) {
        try { await client.query("ROLLBACK"); } catch (rollbackError) { console.error("PostgreSQL rollback failed:", rollbackError); }
      }
      if (commitStarted) {
        console.error("Commit outcome is unknown. Uploaded photos were retained; inspect PostgreSQL before retrying.");
      } else {
        for (const url of uploaded) {
          try { await deleteBlob(url); } catch (cleanupError) { console.error(`Could not remove migration upload ${url}:`, cleanupError); }
        }
      }
    }
    throw error;
  } finally {
    source.close();
    if (client) client.release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [databasePath, sitePath] = process.argv.slice(2);
  if (!databasePath || !sitePath || !process.env.DATABASE_URL || !process.env.BLOB_READ_WRITE_TOKEN) {
    console.error("Usage: node scripts/migrate-vercel.mjs <sqlite-backup> <old-site-directory>");
    console.error("Set DATABASE_URL and BLOB_READ_WRITE_TOKEN in your environment first.");
    process.exitCode = 1;
  } else {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      const result = await migrate(databasePath, sitePath, { pool });
      console.log(`Migration complete: ${result.admins} administrators, ${result.animals} animals, ${result.photos} photos, ${result.pages} edited pages.`);
    } catch (error) {
      console.error("Migration failed:", error.message);
      process.exitCode = 1;
    } finally {
      await pool.end();
    }
  }
}
