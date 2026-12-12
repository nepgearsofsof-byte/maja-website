const detaljer = document.getElementById("dyr");
const params = new URLSearchParams(location.search);
const type = params.get("type");
const id = params.get("id");
const oversigter = { breeding: "avlsdyr.html", rabbits: "kaniner.html", kittens: "killinger.html" };

async function visDyr() {
  if (!Object.hasOwn(oversigter, type) || !/^[1-9]\d*$/.test(id || "")) {
    detaljer.textContent = "Ugyldigt dyr.";
    return;
  }
  try {
    const response = await fetch("api/index.php?action=animals&type=" + encodeURIComponent(type) + "&id=" + encodeURIComponent(id));
    if (response.status === 404) {
      detaljer.textContent = "Dyret blev ikke fundet.";
      return;
    }
    if (!response.ok) throw new Error("Kunne ikke hente dyret.");
    const data = await response.json();
    const dyr = data.animals[0];
    document.title = dyr.name + " – Maja's Dyr";
    const titel = document.createElement("h2");
    titel.textContent = dyr.name;
    const info = document.createElement("p");
    info.textContent = [dyr.breed, dyr.sex, dyr.details ? "Type: " + dyr.details : "", dyr.status, dyr.price ? Number(dyr.price).toLocaleString("da-DK") + " kr." : ""].filter(Boolean).join(" · ");
    const fotos = document.createElement("div");
    fotos.className = "dyre-fotos";
    function lavBillede(sti, index) {
      const billede = document.createElement("img");
      billede.src = sti;
      billede.alt = dyr.name + " – billede " + (index + 1);
      return billede;
    }
    const tilbage = document.createElement("a");
    tilbage.href = oversigter[type];
    const fane = params.get("fane");
    if (type === "breeding" && ["avl-kaniner", "avl-katte", "avl-dvaergvaedder", "avl-fransk-vaedder"].includes(fane)) {
      tilbage.href += "#" + fane;
    }
    tilbage.textContent = "Tilbage til oversigten";
    if (type === "breeding") {
      dyr.photos.forEach((sti, index) => fotos.append(lavBillede(sti, index)));
      if (!dyr.photos.length) fotos.textContent = "Billeder kommer.";
      detaljer.replaceChildren(titel, info, fotos, tilbage);
    } else {
      const profil = document.createElement("div");
      profil.className = "dyre-profil";
      if (dyr.photos.length) profil.append(lavBillede(dyr.photos[0], 0));
      else profil.textContent = "Billeder kommer.";
      let billedområde = profil;
      if (dyr.parents) {
        billedområde = document.createElement("div");
        billedområde.className = "dyre-portraet";
        const lavForælder = (rolle, tekst) => {
          const kort = document.createElement("div");
          kort.className = "parent-card";
          const overskrift = document.createElement("h3");
          overskrift.textContent = tekst;
          kort.append(overskrift);
          const forælder = dyr.parents[rolle];
          if (forælder && forælder.image) {
            const billede = document.createElement("img");
            billede.src = forælder.image;
            billede.alt = tekst + (forælder.name ? " – " + forælder.name : "");
            kort.append(billede);
          }
          const navn = document.createElement("p");
          navn.textContent = forælder ? (forælder.name || "Anden") : "Ikke oplyst";
          kort.append(navn);
          return kort;
        };
        billedområde.append(lavForælder("mother", "Mor"), profil, lavForælder("father", "Far"));
      }
      const indhold = [titel, info, billedområde];
      if (dyr.description) {
        const beskrivelse = document.createElement("p");
        beskrivelse.className = "dyre-beskrivelse";
        beskrivelse.textContent = dyr.description;
        indhold.push(beskrivelse);
      }
      if (dyr.photos.length > 1) {
        const fotoTitel = document.createElement("h3");
        fotoTitel.textContent = "Flere billeder";
        dyr.photos.slice(1).forEach((sti, index) => fotos.append(lavBillede(sti, index + 1)));
        indhold.push(fotoTitel, fotos);
      }
      detaljer.replaceChildren(...indhold, tilbage);
    }
  } catch (error) {
    console.error(error);
    detaljer.textContent = "Dyret kunne ikke indlæses. Prøv igen senere.";
  }
}

visDyr();
