const loginForm = document.getElementById("login");
const admin = document.getElementById("administration");
const adgangskodeForm = document.getElementById("adgangskode-form");
const form = document.getElementById("dyr-form");
const type = document.getElementById("type");
const besked = document.getElementById("besked");
const liste = document.getElementById("liste");
let csrf = "";
let valgt = null;
let animals = [];
let billeder = [];
let avlsdyr = [];
let forælderBilleder = { mother: "", father: "" };

function visForældre() {
  for (const rolle of ["mother", "father"]) {
    const select = form.elements[rolle];
    const anden = select.value === "other";
    document.getElementById(rolle + "-other").hidden = !anden;
    const preview = document.getElementById(rolle + "-preview");
    preview.replaceChildren();
    const valgtAvlsdyr = avlsdyr.find(dyr => String(dyr.id) === select.value);
    const sti = anden ? forælderBilleder[rolle] : valgtAvlsdyr?.image;
    if (sti) {
      const billede = document.createElement("img");
      billede.src = sti;
      billede.alt = rolle === "mother" ? "Mor" : "Far";
      preview.append(billede);
    }
    if (anden && form.elements[rolle + "File"].files.length) {
      const tekst = document.createElement("p");
      tekst.textContent = "Nyt billede: " + form.elements[rolle + "File"].files[0].name;
      preview.append(tekst);
    }
  }
}

function udfyldForældre(parents = {}) {
  forælderBilleder = { mother: "", father: "" };
  for (const [rolle, køn] of [["mother", "Hun"], ["father", "Han"]]) {
    const select = form.elements[rolle];
    const muligheder = avlsdyr.filter(dyr => dyr.sex === køn &&
      (type.value === "kittens" ? dyr.breed === "Maine Coon" : dyr.breed !== "Maine Coon"));
    select.replaceChildren(new Option("Ikke oplyst", ""), ...muligheder.map(dyr => new Option(dyr.name + " – " + dyr.breed, dyr.id)), new Option("Anden", "other"));
    const parent = parents[rolle];
    if (parent) {
      const id = parent.breeding_id == null ? "" : String(parent.breeding_id);
      if (id && muligheder.some(dyr => String(dyr.id) === id)) select.value = id;
      else {
        select.value = "other";
        form.elements[rolle + "Name"].value = parent.name;
        forælderBilleder[rolle] = parent.image;
      }
    }
  }
  visForældre();
}

for (const rolle of ["mother", "father"]) {
  form.elements[rolle].addEventListener("change", visForældre);
  form.elements[rolle + "File"].addEventListener("change", visForældre);
  document.getElementById(rolle + "-remove").addEventListener("click", () => {
    forælderBilleder[rolle] = "";
    form.elements[rolle + "File"].value = "";
    visForældre();
  });
}

async function api(action, options = {}) {
  const headers = { ...options.headers };
  if (options.method && options.method !== "GET") headers["X-CSRF-Token"] = csrf;
  const response = await fetch("api/index.php?action=" + action, { ...options, headers });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Anmodningen mislykkedes.");
  return data;
}

function visFejl(error) {
  console.error(error);
  besked.textContent = error.message || "Der opstod en fejl.";
}

function racer() {
  const muligheder = type.value === "kittens" ? ["Maine Coon"] :
    type.value === "rabbits" ? ["Dværgvædder", "Fransk vædder"] :
      ["Dværgvædder", "Fransk vædder", "Maine Coon"];
  form.elements.breed.replaceChildren(...muligheder.map(race => new Option(visRace(race), race)));
  document.getElementById("foraeldre-felt").hidden = type.value === "breeding";
}

function ryd() {
  form.reset();
  valgt = null;
  billeder = [];
  racer();
  udfyldForældre();
  document.getElementById("form-titel").textContent = "Tilføj dyr";
  visBilleder();
}

function visBilleder() {
  const container = document.getElementById("billeder");
  container.replaceChildren();
  if (!billeder.length) container.textContent = "Ingen billeder valgt.";
  billeder.forEach((billede, index) => {
    const række = document.createElement("div");
    række.className = "admin-photo";
    if (typeof billede === "string") {
      const preview = document.createElement("img");
      preview.src = billede;
      preview.alt = "";
      række.append(preview);
    }
    const navn = document.createElement("span");
    navn.textContent = (index === 0 ? "Forside: " : "") + (typeof billede === "string" ? "Gemt billede" : billede.name);
    række.append(navn);
    [["Op", -1], ["Ned", 1], ["Fjern", 0]].forEach(([tekst, retning]) => {
      const knap = document.createElement("button");
      knap.type = "button";
      knap.textContent = tekst;
      knap.setAttribute("aria-label", tekst + " billede " + (index + 1));
      knap.disabled = (retning === -1 && index === 0) || (retning === 1 && index === billeder.length - 1);
      knap.addEventListener("click", () => {
        if (retning === 0) billeder.splice(index, 1);
        else [billeder[index], billeder[index + retning]] = [billeder[index + retning], billeder[index]];
        visBilleder();
      });
      række.append(knap);
    });
    container.append(række);
  });
}

form.elements.imageFile.addEventListener("change", event => {
  billeder.push(...event.target.files);
  event.target.value = "";
  visBilleder();
});

async function opdaterListe() {
  const valgtType = type.value;
  const [data, breedingData] = await Promise.all([
    api("animals&type=" + encodeURIComponent(valgtType)),
    valgtType === "breeding" ? Promise.resolve(null) : api("animals&type=breeding")
  ]);
  if (valgtType !== type.value) return;
  avlsdyr = breedingData ? breedingData.animals : [];
  udfyldForældre(valgt?.parents);
  animals = data.animals;
  liste.replaceChildren();
  if (!animals.length) liste.textContent = "Ingen dyr i denne gruppe.";
  animals.forEach(animal => {
    const række = document.createElement("div");
    række.className = "admin-row";
    const navn = document.createElement("span");
    navn.textContent = animal.name + " – " + animal.breed;
    const rediger = document.createElement("button");
    rediger.type = "button";
    rediger.textContent = "Rediger";
    rediger.addEventListener("click", () => {
      valgt = animal;
      form.reset();
      racer();
      billeder = [...animal.photos];
      visBilleder();
      ["name", "breed", "sex", "details", "description", "status", "price"].forEach(field => { form.elements[field].value = animal[field]; });
      udfyldForældre(animal.parents);
      document.getElementById("form-titel").textContent = "Rediger " + animal.name;
      form.elements.name.focus();
    });
    const slet = document.createElement("button");
    slet.type = "button";
    slet.textContent = "Slet";
    slet.addEventListener("click", async () => {
      if (!confirm("Slet " + animal.name + "?")) return;
      try {
        const result = await api("animals&type=" + encodeURIComponent(type.value), {
          method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: animal.id })
        });
        if (valgt && valgt.id === animal.id) ryd();
        await opdaterListe();
        besked.textContent = result.warning || "Dyret er slettet.";
      } catch (error) { visFejl(error); }
    });
    række.append(navn, rediger, slet);
    liste.append(række);
  });
}

loginForm.addEventListener("submit", async event => {
  event.preventDefault();
  try {
    const result = await api("login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: loginForm.elements.username.value, password: loginForm.elements.password.value })
    });
    csrf = result.csrf;
    loginForm.reset();
    loginForm.hidden = true;
    admin.hidden = false;
    besked.textContent = "Du er logget ind.";
    await opdaterListe();
  } catch (error) { visFejl(error); }
});

document.getElementById("logout").addEventListener("click", async () => {
  try {
    await api("logout", { method: "POST" });
    admin.hidden = true;
    loginForm.hidden = false;
    adgangskodeForm.reset();
    resetPageEditors();
    ryd();
    const session = await api("session");
    csrf = session.csrf;
    besked.textContent = "Du er logget ud.";
  } catch (error) { visFejl(error); }
});

adgangskodeForm.addEventListener("submit", async event => {
  event.preventDefault();
  const currentPassword = adgangskodeForm.elements.currentPassword.value;
  const newPassword = adgangskodeForm.elements.newPassword.value;
  if (newPassword !== adgangskodeForm.elements.confirmPassword.value) {
    besked.textContent = "De nye adgangskoder er ikke ens.";
    return;
  }
  const knap = adgangskodeForm.querySelector('button[type="submit"]');
  knap.disabled = true;
  try {
    const result = await api("change-password", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword, newPassword })
    });
    csrf = result.csrf;
    adgangskodeForm.reset();
    besked.textContent = "Adgangskoden er ændret.";
  } catch (error) { visFejl(error); }
  finally { knap.disabled = false; }
});

type.addEventListener("change", async () => {
  ryd();
  liste.textContent = "Indlæser dyr...";
  try { await opdaterListe(); } catch (error) { visFejl(error); liste.textContent = "Kunne ikke indlæse dyr."; }
});
document.getElementById("annuller").addEventListener("click", ryd);

async function forberedUpload(file) {
  if (file.size > 5 * 1024 * 1024) throw new Error("Vælg et billede på højst 5 MB.");
  if (file.size <= 4 * 1024 * 1024) return file;
  const image = await createImageBitmap(file);
  try {
    if (image.width * image.height > 20000000) throw new Error("Billedet er for stort.");
    const canvas = document.createElement("canvas");
    let scale = 1;
    for (let attempt = 0; attempt < 8; attempt++) {
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 0.85));
      if (!blob || blob.type !== "image/webp") throw new Error("Billedet kunne ikke klargøres til upload.");
      if (blob.size <= 4 * 1024 * 1024) return new File([blob], "upload.webp", { type: blob.type });
      scale *= 0.8;
    }
    throw new Error("Billedet kunne ikke klargøres til upload.");
  } finally {
    image.close();
  }
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  const valgtType = type.value;
  const controls = admin.querySelectorAll("button, input, select, textarea");
  const disabledStates = Array.from(controls, control => control.disabled);
  controls.forEach(control => { control.disabled = true; });
  try {
    for (let index = 0; index < billeder.length; index++) {
      if (typeof billeder[index] !== "string") {
        const upload = new FormData();
        upload.append("image", await forberedUpload(billeder[index]));
        billeder[index] = (await api("upload", { method: "POST", body: upload })).path;
      }
    }
    const parents = {};
    if (valgtType !== "breeding") {
      for (const rolle of ["mother", "father"]) {
        const selection = form.elements[rolle].value;
        if (!selection) {
          parents[rolle] = null;
        } else if (selection === "other") {
          const fileInput = form.elements[rolle + "File"];
          if (fileInput.files.length) {
            const upload = new FormData();
            upload.append("image", await forberedUpload(fileInput.files[0]));
            forælderBilleder[rolle] = (await api("upload", { method: "POST", body: upload })).path;
            fileInput.value = "";
          }
          parents[rolle] = { breeding_id: "", name: form.elements[rolle + "Name"].value, image: forælderBilleder[rolle] };
        } else {
          parents[rolle] = { breeding_id: selection, name: "", image: "" };
        }
      }
    }
    const data = { photos: billeder };
    if (valgtType !== "breeding") data.parents = parents;
    ["name", "breed", "sex", "details", "description", "status", "price"].forEach(field => { data[field] = form.elements[field].value; });
    if (valgt) data.id = valgt.id;
    const result = await api("animals&type=" + encodeURIComponent(valgtType), {
      method: valgt ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data)
    });
    ryd();
    await opdaterListe();
    besked.textContent = result.warning || "Dyret er gemt.";
  } catch (error) { visFejl(error); }
  finally {
    controls.forEach((control, index) => { control.disabled = disabledStates[index]; });
    visBilleder();
  }
});

async function start() {
  try {
    const session = await api("session");
    csrf = session.csrf;
    loginForm.hidden = session.authenticated;
    admin.hidden = !session.authenticated;
    if (session.authenticated) await opdaterListe();
  } catch (error) { visFejl(error); }
}
racer();
visBilleder();
start();
