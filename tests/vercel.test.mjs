import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PGlite } from "@electric-sql/pglite";
import bcrypt from "bcryptjs";
import sharp from "sharp";
import { createHandler } from "../api/site.js";
import { migrate } from "../scripts/migrate-vercel.mjs";

test("Vercel API preserves admin, page, animal and image behavior", async () => {
  const memory = new PGlite();
  await memory.exec(await readFile(new URL("../scripts/schema.sql", import.meta.url), "utf8"));
  const client = { query: (...args) => memory.query(...args), release() {} };
  const db = { query: client.query, connect: async () => client, end: () => memory.close() };
  const password = "test-admin-password";
  const passwordHash = (await bcrypt.hash(password, 10)).replace(/^\$2b\$/, "$2y$");
  await db.query("INSERT INTO admins (username, password_hash) VALUES ($1,$2)", ["admin", passwordHash]);
  const blobs = new Map();
  let nextBlob = 0;
  let failDeletion = false;
  const handle = createHandler({
    db,
    uploadBlob: async (_name, buffer) => {
      const url = `https://example.public.blob.vercel-storage.com/${++nextBlob}.png`;
      blobs.set(url, buffer);
      return { url };
    },
    deleteBlob: async url => {
      if (failDeletion) throw new Error("test deletion failure");
      blobs.delete(url);
    }
  });

  await test("migrates existing SQLite accounts, pages, animals and photos without modifying the source", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "maja-migration-test-"));
    const memory = new PGlite();
    const client = {
      query: async (sql, args) => sql.includes("CREATE TABLE admins") ? memory.exec(sql) : memory.query(sql, args),
      release() {}
    };
    const pool = { connect: async () => client };
    const blobs = new Map();
    const uploadBlob = async (name, buffer) => {
      const url = `https://example.public.blob.vercel-storage.com/${name}`;
      blobs.set(url, buffer);
      return { url };
    };
    const deleteBlob = async url => { blobs.delete(url); };
    try {
      await mkdir(path.join(temp, "images", "uploads"), { recursive: true });
      const upload = `images/uploads/${"a".repeat(32)}.png`;
      await writeFile(path.join(temp, "images", "Maple.jpg"), "original");
      await writeFile(path.join(temp, ...upload.split("/")), "upload");
      const sqlitePath = path.join(temp, "backup.sqlite");
      const sqlite = new DatabaseSync(sqlitePath);
      sqlite.exec(`
        CREATE TABLE admins (id INTEGER, username TEXT, password_hash TEXT);
        CREATE TABLE breeding_animals (id INTEGER, name TEXT, breed TEXT, sex TEXT, details TEXT, description TEXT, status TEXT, price TEXT, image TEXT, updated_at TEXT);
        CREATE TABLE rabbits AS SELECT * FROM breeding_animals WHERE 0;
        CREATE TABLE kittens AS SELECT * FROM breeding_animals WHERE 0;
        CREATE TABLE breeding_animals_photos (animal_id INTEGER, position INTEGER, path TEXT);
        CREATE TABLE rabbits_photos (animal_id INTEGER, position INTEGER, path TEXT);
        CREATE TABLE kittens_photos (animal_id INTEGER, position INTEGER, path TEXT);
        CREATE TABLE rabbits_parents (animal_id INTEGER, role TEXT, breeding_id INTEGER, name TEXT, image TEXT);
        CREATE TABLE kittens_parents (animal_id INTEGER, role TEXT, breeding_id INTEGER, name TEXT, image TEXT);
        CREATE TABLE page_content (page TEXT, content TEXT);
      `);
      sqlite.prepare("INSERT INTO admins VALUES (?,?,?)").run(4, "admin", "$2y$10$example");
      sqlite.prepare("INSERT INTO breeding_animals VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(7, "Maple", "Dværgvædder", "Hun", "", "beskrivelse", "", "", "images/Maple.jpg", "2026-01-01");
      sqlite.prepare("INSERT INTO rabbits VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(5, "Baby", "Dværgvædder", "Hun", "", "", "", "", upload, "2026-01-01");
      sqlite.prepare("INSERT INTO breeding_animals_photos VALUES (?,?,?)").run(7, 0, "images/Maple.jpg");
      sqlite.prepare("INSERT INTO rabbits_photos VALUES (?,?,?)").run(5, 0, upload);
      sqlite.prepare("INSERT INTO rabbits_parents VALUES (?,?,?,?,?)").run(5, "mother", 7, "Maple", "images/Maple.jpg");
      sqlite.prepare("INSERT INTO page_content VALUES (?,?)").run("about", '{"text":{"about-01":"Saved"},"links":{}}');
      sqlite.close();
      const result = await migrate(sqlitePath, temp, { pool, uploadBlob, deleteBlob });
      assert.deepEqual(result, { admins: 1, animals: 2, photos: 2, pages: 1 });
      const original = (await memory.query("SELECT image FROM breeding_animals WHERE id=7")).rows[0].image;
      const uploaded = (await memory.query("SELECT image FROM rabbits WHERE id=5")).rows[0].image;
      assert.equal(blobs.get(original).toString(), "original");
      assert.equal(blobs.get(uploaded).toString(), "upload");
      assert.equal((await memory.query("SELECT image FROM rabbits_parents")).rows[0].image, original);
      assert.equal((await memory.query("SELECT protected FROM uploads WHERE path=$1", [original])).rows[0].protected, true);
      assert.equal((await memory.query("SELECT protected FROM uploads WHERE path=$1", [uploaded])).rows[0].protected, false);
      assert.equal((await memory.query("SELECT content FROM page_content")).rows[0].content, '{"text":{"about-01":"Saved"},"links":{}}');
      assert.equal((await memory.query("SELECT username, password_hash FROM admins")).rows[0].password_hash, "$2y$10$example");
      const newAnimal = await memory.query(`INSERT INTO breeding_animals (name,breed,sex,updated_at)
        VALUES ('Next','Maine Coon','Hun','2026-01-01') RETURNING id`);
      assert.ok(newAnimal.rows[0].id > 7, "the identity sequence advances beyond migrated IDs");
      assert.equal((await readFile(path.join(temp, ...upload.split("/")))).toString(), "upload");
      await assert.rejects(migrate(sqlitePath, temp, { pool, uploadBlob, deleteBlob }));
      assert.equal(blobs.size, 2, "failed repeat migration removes only its own uploads");
    } finally {
      await memory.close();
      await rm(temp, { recursive: true, force: true });
    }
  });
  let cookie = "";
  let csrf = "";
  async function request(action, { method = "GET", data, token = csrf, expected = 200 } = {}) {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (method !== "GET") headers["x-csrf-token"] = token;
    let body;
    if (data instanceof FormData) body = data;
    else if (data !== undefined) { body = JSON.stringify(data); headers["content-type"] = "application/json"; }
    const response = await handle(new Request(`https://test.example/api/index.php?action=${action}`, { method, headers, body }));
    if (response.headers.get("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    if (result.csrf) csrf = result.csrf;
    return result;
  }
  await request("session");
  const about = { text: { "about-01": "Ny tekst" }, links: {} };
  await request("page-content&page=about", { method: "PUT", data: about, expected: 401 });
  await request("login", { method: "POST", data: { username: "admin", password }, token: "wrong", expected: 403 });
  await request("login", { method: "POST", data: { username: "admin", password } });
  await request("page-content&page=about", { method: "PUT", data: about });
  assert.deepEqual(await request("page-content&page=about"), about);
  await request("page-content&page=contact", { method: "PUT", data: { text: {}, links: { email: "javascript:alert(1)" } }, expected: 400 });
  await request("animals&type=__proto__", { expected: 400 });

  const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
  const form = new FormData();
  form.append("image", new Blob([png], { type: "image/png" }), "photo.png");
  const photo = (await request("upload", { method: "POST", data: form, expected: 201 })).path;
  assert.ok(blobs.has(photo));
  const animal = { name: "Maple", breed: "Dværgvædder", sex: "Hun", details: "Satin", description: "Hej",
    status: "", price: "", photos: [photo] };
  await request("animals&type=breeding", { method: "POST", data: animal, expected: 201 });
  const saved = (await request("animals&type=breeding")).animals[0];
  assert.equal(saved.description, "Hej");
  assert.deepEqual(saved.photos, [photo]);
  const rabbit = { ...animal, name: "Baby", photos: [], parents: {
    mother: { breeding_id: saved.id, name: "", image: "" }, father: null
  } };
  await request("animals&type=rabbits", { method: "POST", data: rabbit, expected: 201 });
  const baby = (await request("animals&type=rabbits")).animals[0];
  assert.equal(baby.parents.mother.image, photo);
  await request("animals&type=breeding", { method: "DELETE", data: { id: saved.id } });
  assert.ok(blobs.has(photo), "parent snapshot keeps the uploaded photo");
  assert.equal((await request("animals&type=rabbits")).animals[0].parents.mother.name, "Maple");
  await request("animals&type=rabbits", { method: "DELETE", data: { id: baby.id } });
  assert.ok(!blobs.has(photo), "last reference releases the uploaded photo");
  const secondForm = new FormData();
  secondForm.append("image", new Blob([png], { type: "image/png" }), "photo.png");
  const blockedPhoto = (await request("upload", { method: "POST", data: secondForm, expected: 201 })).path;
  await request("animals&type=breeding", { method: "POST", data: { ...animal, photos: [blockedPhoto] }, expected: 201 });
  const blockedAnimal = (await request("animals&type=breeding")).animals[0];
  failDeletion = true;
  const deleted = await request("animals&type=breeding", { method: "DELETE", data: { id: blockedAnimal.id } });
  assert.ok(deleted.warning, "storage deletion failures are reported");
  await request("animals&type=breeding", { method: "POST", data: { ...animal, photos: [blockedPhoto] }, expected: 400 });
  failDeletion = false;
  await request("change-password", { method: "POST", data: { currentPassword: password, newPassword: "new-admin-password" } });
  await request("logout", { method: "POST" });
  await request("session");
  await request("login", { method: "POST", data: { username: "admin", password }, expected: 401 });
  await request("login", { method: "POST", data: { username: "admin", password: "new-admin-password" } });
  await db.end();
});
