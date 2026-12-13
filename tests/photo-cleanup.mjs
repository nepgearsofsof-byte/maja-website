import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const php = process.env.PHP_BINARY || "php";
const options = process.env.PHP_EXTENSION_DIR
  ? ["-d", `extension_dir=${process.env.PHP_EXTENSION_DIR}`, "-d", "extension=pdo_sqlite", "-d", "extension=sqlite3", "-d", "extension=gd"]
  : [];
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "maja-photo-cleanup-"));
let server;

function run(args, input) {
  const result = spawnSync(php, [...options, ...args], { input });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return result.stdout;
}

try {
  const site = path.join(temp, "site");
  fs.mkdirSync(site);
  fs.cpSync(path.join(root, "api"), path.join(site, "api"), { recursive: true });
  const db = path.join(temp, "test.sqlite").replaceAll("\\", "\\\\").replaceAll("'", "\\'");
  fs.writeFileSync(path.join(temp, "maja-config.php"), `<?php return ['database' => '${db}'];`);
  run([path.join(site, "api", "setup.php")], "tester\nunique-test-password\n");
  run(["-r", `$db = new PDO('sqlite:${db}'); foreach (['breeding_animals', 'rabbits', 'kittens'] as $table) $db->exec("ALTER TABLE $table DROP COLUMN description");`]);
  run([path.join(site, "api", "migrate-descriptions.php")]);
  run([path.join(site, "api", "migrate-descriptions.php")]);
  run(["-r", `$db = new PDO('sqlite:${db}'); $db->exec('DROP TABLE rabbits_parents'); $db->exec('DROP TABLE kittens_parents');`]);
  run([path.join(site, "api", "migrate-parents.php")]);
  run([path.join(site, "api", "migrate-parents.php")]);
  const image = run(["-r", "imagepng(imagecreatetruecolor(1, 1));"]);
  fs.mkdirSync(path.join(site, "images"));
  for (const name of ["Akari", "Shila", "Tsuki", "Maple", "Buster", "Maisie", "Mavis", "Kaufka", "Isaac"]) {
    for (const suffix of ["", " 2", " 3", " 4", ...(name === "Kaufka" ? [] : [" 5"])]) {
      fs.writeFileSync(path.join(site, "images", `${name}${suffix}.jpg`), image);
    }
  }
  run([path.join(site, "api", "import-photos.php")]);
  run([path.join(site, "api", "import-photos.php")]);

  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  server = spawn(php, [...options, "-S", `127.0.0.1:${port}`, "-t", site], { stdio: "ignore" });
  const url = `http://127.0.0.1:${port}/api/index.php?action=`;
  let cookie = "";
  let csrf = "";
  async function request(action, { method = "GET", body, expected = 200 } = {}) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (method !== "GET") headers["X-CSRF-Token"] = csrf;
    if (body && !(body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(body);
    }
    const response = await fetch(url + action, { method, headers, body });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  let session;
  for (let i = 0; i < 50; i++) {
    try { session = await request("session"); break; }
    catch (error) {
      if (error.cause?.code !== "ECONNREFUSED") throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  assert.ok(session, "test server did not start");
  csrf = session.csrf;
  csrf = (await request("login", { method: "POST", body: { username: "tester", password: "unique-test-password" } })).csrf;

  async function upload() {
    const body = new FormData();
    body.append("image", new Blob([image], { type: "image/png" }), "test.png");
    return (await request("upload", { method: "POST", body, expected: 201 })).path;
  }
  function file(photo) { return path.join(site, ...photo.split("/")); }
  function animal(name, breed, photos) {
    return { name, breed, sex: "Hun", details: "", status: "", price: "", photos };
  }
  async function create(type, data) {
    await request(`animals&type=${type}`, { method: "POST", body: data, expected: 201 });
    return (await request(`animals&type=${type}`)).animals.find(item => item.name === data.name).id;
  }
  async function update(type, data, expected = 200) {
    return request(`animals&type=${type}`, { method: "PUT", body: data, expected });
  }
  async function remove(type, id, expected = 200) {
    return request(`animals&type=${type}`, { method: "DELETE", body: { id }, expected });
  }

  const breeding = (await request("animals&type=breeding")).animals;
  assert.equal(breeding.find(item => item.name === "Maple").details, "Satin");
  assert.equal(breeding.find(item => item.name === "Maple").description, "");
  for (const name of ["Akari", "Shila", "Tsuki", "Maple", "Buster", "Maisie", "Mavis", "Kaufka", "Issac"]) {
    const saved = breeding.find(item => item.name === name);
    const fileName = name === "Issac" ? "Isaac" : name;
    const suffixes = ["", " 2", " 3", " 4", ...(name === "Kaufka" ? [] : [" 5"])];
    assert.deepEqual(saved.photos, suffixes.map(suffix => `images/${fileName}${suffix}.jpg`));
    assert.equal(saved.image, `images/${fileName}.jpg`);
  }
  const akari = breeding.find(item => item.name === "Akari");
  akari.photos = [...akari.photos].reverse();
  await update("breeding", akari);
  const removedOriginal = akari.photos.pop();
  const originalResult = await update("breeding", akari);
  assert.ok(!originalResult.warning && fs.existsSync(file(removedOriginal)), "removing an original must preserve its file");
  akari.photos.push("images/Shila.jpg");
  await update("breeding", akari, 400);
  akari.photos.pop();
  const deletedOriginals = await remove("breeding", akari.id);
  assert.ok(!deletedOriginals.warning && akari.photos.every(photo => fs.existsSync(file(photo))), "deleting an animal must preserve its original files");

  const shared = await upload();
  const other = await upload();
  const replacement = await upload();
  const breedingWithDescription = animal("Description test", "Maine Coon", []);
  breedingWithDescription.description = "Første linje\nAnden linje";
  breedingWithDescription.id = await create("breeding", breedingWithDescription);
  let savedBreeding = (await request(`animals&type=breeding&id=${breedingWithDescription.id}`)).animals[0];
  assert.equal(savedBreeding.description, breedingWithDescription.description);
  breedingWithDescription.description = "Opdateret beskrivelse";
  await update("breeding", breedingWithDescription);
  savedBreeding = (await request(`animals&type=breeding&id=${breedingWithDescription.id}`)).animals[0];
  assert.equal(savedBreeding.description, breedingWithDescription.description);
  await update("breeding", { ...breedingWithDescription, description: "" });
  savedBreeding = (await request(`animals&type=breeding&id=${breedingWithDescription.id}`)).animals[0];
  assert.equal(savedBreeding.description, "");
  const rabbit = animal("Test rabbit", "Dværgvædder", [shared, other]);
  rabbit.details = "Satin";
  rabbit.description = "Første linje\nAnden linje";
  rabbit.id = await create("rabbits", rabbit);
  const kitten = animal("Test kitten", "Maine Coon", [shared]);
  kitten.description = "En legesyg killing.";
  kitten.id = await create("kittens", kitten);
  for (const [type, animal] of [["rabbits", rabbit], ["kittens", kitten]]) {
    let saved = (await request(`animals&type=${type}&id=${animal.id}`)).animals[0];
    assert.equal(saved.details, animal.details);
    assert.equal(saved.description, animal.description);
    const updatedDescription = animal.description + " Opdateret.";
    await update(type, { ...animal, description: updatedDescription });
    const legacyUpdate = { ...animal };
    delete legacyUpdate.description;
    await update(type, legacyUpdate);
    saved = (await request(`animals&type=${type}&id=${animal.id}`)).animals[0];
    assert.equal(saved.description, updatedDescription, "older clients must not erase descriptions");
    animal.description = updatedDescription;
    await update(type, { ...animal, description: "x".repeat(4001) }, 400);
  }

  rabbit.photos = [other, shared];
  await update("rabbits", rabbit);
  assert.ok(fs.existsSync(file(shared)) && fs.existsSync(file(other)), "reordering must not delete files");
  rabbit.photos = [other, replacement];
  await update("rabbits", rabbit);
  assert.ok(fs.existsSync(file(shared)), "another animal still uses the shared file");
  await remove("kittens", kitten.id);
  assert.ok(!fs.existsSync(file(shared)), "the last reference must remove the file");

  rabbit.photos = [other, "images/uploads/" + "f".repeat(32) + ".png"];
  await update("rabbits", rabbit, 400);
  assert.ok(fs.existsSync(file(replacement)), "failed saves must not remove existing photos");
  rabbit.photos = [replacement];
  await update("rabbits", rabbit);
  assert.ok(!fs.existsSync(file(other)) && fs.existsSync(file(replacement)), "removing a photo must only delete its unused file");
  await remove("rabbits", rabbit.id);
  assert.ok(!fs.existsSync(file(replacement)), "animal deletion must remove its files");
  await remove("rabbits", rabbit.id, 404);

  const blocked = await upload();
  const blockedAnimal = animal("Blocked", "Dværgvædder", [blocked]);
  blockedAnimal.id = await create("rabbits", blockedAnimal);
  fs.unlinkSync(file(blocked));
  fs.mkdirSync(file(blocked));
  const result = await remove("rabbits", blockedAnimal.id);
  assert.ok(result.warning, "file deletion failure must be reported after the animal is deleted");

  const maple = breeding.find(item => item.name === "Maple");
  const buster = breeding.find(item => item.name === "Buster");
  const parentPhoto = await upload();
  const offspring = animal("Parent test", "Dværgvædder", []);
  offspring.parents = {
    mother: { breeding_id: String(maple.id), name: "", image: "" },
    father: { breeding_id: "", name: "Udefra", image: parentPhoto }
  };
  offspring.id = await create("rabbits", offspring);
  let saved = (await request(`animals&type=rabbits&id=${offspring.id}`)).animals[0];
  assert.equal(saved.parents.mother.name, "Maple");
  assert.equal(saved.parents.mother.image, "images/Maple.jpg");
  assert.equal(saved.parents.father.image, parentPhoto);
  const updatedMaplePhoto = await upload();
  await update("breeding", { ...maple, name: "Maple updated", photos: [updatedMaplePhoto, ...maple.photos] });
  saved = (await request(`animals&type=rabbits&id=${offspring.id}`)).animals[0];
  assert.equal(saved.parents.mother.name, "Maple updated");
  assert.equal(saved.parents.mother.image, updatedMaplePhoto);
  await update("rabbits", { ...offspring, parents: { ...offspring.parents, father: { breeding_id: String(maple.id), name: "", image: "" } } }, 400);
  await update("rabbits", { ...offspring, parents: { ...offspring.parents, father: { breeding_id: String(buster.id), name: "", image: "" } } });
  assert.ok(!fs.existsSync(file(parentPhoto)), "replaced external parent image must be removed");
  const legacyOffspring = { ...offspring };
  delete legacyOffspring.parents;
  await update("rabbits", legacyOffspring);
  saved = (await request(`animals&type=rabbits&id=${offspring.id}`)).animals[0];
  assert.equal(saved.parents.father.name, "Buster", "legacy updates must preserve parents");
  await remove("breeding", maple.id);
  saved = (await request(`animals&type=rabbits&id=${offspring.id}`)).animals[0];
  assert.equal(saved.parents.mother.breeding_id, null);
  assert.equal(saved.parents.mother.name, "Maple updated");
  assert.equal(saved.parents.mother.image, updatedMaplePhoto);
  assert.ok(fs.existsSync(file(updatedMaplePhoto)), "parent snapshot must retain the deleted breeding animal's image");
  await update("rabbits", saved);
  await update("rabbits", { ...offspring, parents: {
    mother: { breeding_id: "", name: saved.parents.mother.name, image: saved.parents.mother.image },
    father: { breeding_id: String(buster.id), name: "", image: "" }
  } });
  await update("rabbits", { ...offspring, parents: {
    mother: { breeding_id: "", name: "Maple updated", image: "" },
    father: { breeding_id: String(buster.id), name: "", image: "" }
  } });
  assert.ok(!fs.existsSync(file(updatedMaplePhoto)), "removed parent snapshots must release unused images");
  const kittenWithParents = animal("Kitten parents", "Maine Coon", []);
  kittenWithParents.parents = {
    mother: { breeding_id: String(breeding.find(item => item.name === "Tsuki").id), name: "", image: "" },
    father: { breeding_id: "", name: "Far", image: await upload() }
  };
  kittenWithParents.id = await create("kittens", kittenWithParents);
  saved = (await request(`animals&type=kittens&id=${kittenWithParents.id}`)).animals[0];
  assert.equal(saved.parents.mother.name, "Tsuki");
  assert.equal(saved.parents.father.name, "Far");
  await remove("kittens", kittenWithParents.id);
  assert.ok(!fs.existsSync(file(kittenWithParents.parents.father.image)), "external parent photo must be removed with the animal");
  console.log("Photo cleanup integration tests passed.");
} finally {
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise(resolve => server.once("exit", resolve));
  }
  fs.rmSync(temp, { recursive: true });
}
