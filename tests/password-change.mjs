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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "maja-password-test-"));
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
  run([path.join(site, "api", "setup.php")], "first\nfirst-test-password\n");
  run(["-r", "require $argv[1]; database()->prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)')->execute(['second', password_hash('second-test-password', PASSWORD_DEFAULT)]);", path.join(site, "api", "common.php")]);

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
  const change = { currentPassword: "first-test-password", newPassword: "new-first-password" };
  await request("change-password", { method: "POST", body: change, expected: 401 });
  await request("login", { method: "POST", body: { username: "first", password: change.currentPassword } });
  await request("change-password", { method: "POST", body: change, token: "invalid", expected: 403 });
  await request("change-password", { method: "POST", body: { ...change, currentPassword: "wrong" }, expected: 401 });
  await request("change-password", { method: "POST", body: { ...change, newPassword: "short" }, expected: 400 });
  await request("change-password", { method: "POST", body: { ...change, newPassword: "x".repeat(73) }, expected: 400 });
  const oldCsrf = csrf;
  await request("change-password", { method: "POST", body: change });
  assert.notEqual(csrf, oldCsrf);
  await request("logout", { method: "POST" });
  await request("session");
  await request("login", { method: "POST", body: { username: "first", password: change.currentPassword }, expected: 401 });
  await request("login", { method: "POST", body: { username: "first", password: change.newPassword } });
  await request("logout", { method: "POST" });
  await request("session");
  await request("login", { method: "POST", body: { username: "second", password: "second-test-password" } });
  console.log("Password change tests passed.");
} finally {
  if (server) server.kill();
  fs.rmSync(temp, { recursive: true, force: true });
}
