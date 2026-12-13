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
  ? ["-d", `extension_dir=${process.env.PHP_EXTENSION_DIR}`, "-d", "extension=pdo_sqlite", "-d", "extension=sqlite3"]
  : [];
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "maja-page-test-"));
let server;

function run(args, input) {
  const result = spawnSync(php, [...options, ...args], { input });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.toString());
}

try {
  const site = path.join(temp, "site");
  fs.mkdirSync(site);
  fs.cpSync(path.join(root, "api"), path.join(site, "api"), { recursive: true });
  const db = path.join(temp, "test.sqlite").replaceAll("\\", "\\\\").replaceAll("'", "\\'");
  fs.writeFileSync(path.join(temp, "maja-config.php"), `<?php return ['database' => '${db}'];`);
  run([path.join(site, "api", "setup.php")], "editor\ntest-editor-password\n");
  run(["-r", "require $argv[1]; database()->exec('DROP TABLE page_content');", path.join(site, "api", "common.php")]);
  run([path.join(site, "api", "migrate-page-content.php")]);
  run([path.join(site, "api", "migrate-page-content.php")]);

  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  server = spawn(php, [...options, "-S", `127.0.0.1:${port}`, "-t", site], { stdio: "ignore" });
  const url = `http://127.0.0.1:${port}/api/index.php?action=`;
  let cookie = "";
  let csrf = "";
  async function request(action, { method = "GET", body, expected = 200, token = csrf } = {}) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (method !== "GET") headers["X-CSRF-Token"] = token;
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch(url + action, { method, headers, body: body && JSON.stringify(body) });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    if (result.csrf) csrf = result.csrf;
    return result;
  }
  let started = false;
  for (let i = 0; i < 50; i++) {
    try { await request("session"); started = true; break; }
    catch (error) {
      if (error.cause?.code !== "ECONNREFUSED") throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  assert.ok(started, "test server did not start");
  const about = "page-content&page=about";
  const contact = "page-content&page=contact";
  const aboutContent = { text: { "about-01": "Ny overskrift", "about-02": "<img src=x onerror=alert(1)>" }, links: {} };
  const contactContent = { text: { "contact-phone": "+45 12 34 56 78" }, links: { phone: "tel:+4512345678", email: "mailto:test@example.com", "facebook-cats": "https://example.com/cats" } };
  assert.deepEqual(await request(about), { text: {}, links: {} });
  await request(about, { method: "PUT", body: aboutContent, expected: 401 });
  await request("login", { method: "POST", body: { username: "editor", password: "test-editor-password" } });
  await request(about, { method: "PUT", body: aboutContent, token: "invalid", expected: 403 });
  await request("page-content&page=other", { expected: 400 });
  await request(contact, { method: "PUT", body: { text: {}, links: { phone: "javascript:alert(1)" } }, expected: 400 });
  await request(contact, { method: "PUT", body: { text: {}, links: { "facebook-cats": "http://example.com" } }, expected: 400 });
  await request(about, { method: "PUT", body: { text: { "about-01": "" }, links: {} }, expected: 400 });
  await request(about, { method: "PUT", body: aboutContent });
  await request(contact, { method: "PUT", body: contactContent });
  await request("logout", { method: "POST" });
  assert.deepEqual(await request(about), aboutContent);
  assert.deepEqual(await request(contact), contactContent);
  run([path.join(site, "api", "migrate-page-content.php")]);
  assert.deepEqual(await request(about), aboutContent);
  console.log("Page content tests passed.");
} finally {
  if (server) server.kill();
  fs.rmSync(temp, { recursive: true, force: true });
}
