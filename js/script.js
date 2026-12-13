document.getElementById("aar").textContent = new Date().getFullYear();

function visRace(race) {
  return race === "Fransk vædder" ? "Fransk Vædder" : race;
}

const faner = document.querySelectorAll('[role="tab"]');

function visFane(fane) {
  const gruppe = fane.closest('[role="tablist"]');
  gruppe.querySelectorAll('[role="tab"]').forEach(f => {
    const aktiv = f === fane;
    f.classList.toggle("aktiv", aktiv);
    f.setAttribute("aria-selected", aktiv);
    f.tabIndex = aktiv ? 0 : -1;
    document.getElementById(f.dataset.panel).classList.toggle("aktiv", aktiv);
  });
}

function aktiverFane(fane) {
  const overordnetPanel = fane.closest('[role="tabpanel"]');
  if (overordnetPanel) {
    const overordnetFane = document.getElementById(overordnetPanel.getAttribute("aria-labelledby"));
    if (overordnetFane) aktiverFane(overordnetFane);
  }
  visFane(fane);
}

faner.forEach(fane => {
  fane.addEventListener("click", () => {
    aktiverFane(fane);
    history.replaceState(null, "", "#" + fane.dataset.panel);
  });
  fane.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const gruppe = Array.from(fane.closest('[role="tablist"]').querySelectorAll('[role="tab"]'));
    const indeks = gruppe.indexOf(fane);
    let næsteIndeks = indeks;
    if (event.key === "ArrowRight") næsteIndeks = (indeks + 1) % gruppe.length;
    if (event.key === "ArrowLeft") næsteIndeks = (indeks - 1 + gruppe.length) % gruppe.length;
    if (event.key === "Home") næsteIndeks = 0;
    if (event.key === "End") næsteIndeks = gruppe.length - 1;
    gruppe[næsteIndeks].focus();
    gruppe[næsteIndeks].click();
  });
});

function visFaneFraUrl() {
  const id = location.hash.slice(1);
  const fane = Array.from(faner).find(f => f.dataset.panel === id);
  if (fane) aktiverFane(fane);
}

window.addEventListener("hashchange", visFaneFraUrl);
visFaneFraUrl();

const dyreGrupper = document.querySelectorAll("[data-animals]");
const dyreForespørgsler = new Map();
function hentDyr(type) {
  if (!dyreForespørgsler.has(type)) {
    dyreForespørgsler.set(type, fetch("api/index.php?action=animals&type=" + encodeURIComponent(type))
      .then(response => {
        if (!response.ok) throw new Error("Kunne ikke hente dyr.");
        return response.json();
      }));
  }
  return dyreForespørgsler.get(type);
}

dyreGrupper.forEach(async gruppe => {
  const type = gruppe.dataset.animals;
  try {
    const data = await hentDyr(type);
    const dyr = data.animals.filter(d => d.breed === gruppe.dataset.breed);
    gruppe.replaceChildren();
    if (!dyr.length) {
      gruppe.textContent = "Der er ingen dyr at vise lige nu.";
      return;
    }
    dyr.forEach(d => {
      const kort = document.createElement("a");
      kort.className = "kort";
      kort.href = "dyr.html?type=" + encodeURIComponent(type) + "&id=" + encodeURIComponent(d.id);
      if (type === "breeding") {
        const panel = gruppe.closest('[role="tabpanel"]');
        if (panel) kort.href += "&fane=" + encodeURIComponent(panel.id);
      }
      const foto = document.createElement(d.image ? "img" : "div");
      if (d.image) {
        foto.src = d.image;
        foto.alt = d.name;
      } else {
        foto.className = "foto";
        foto.textContent = "Billede kommer";
      }
      const titel = document.createElement("h3");
      titel.textContent = [d.name, d.sex, d.status].filter(Boolean).join(" - ");
      const detaljer = document.createElement("p");
      detaljer.textContent = [visRace(d.breed), d.details ? "Type: " + d.details : "", d.price ? Number(d.price).toLocaleString("da-DK") + " kr." : ""].filter(Boolean).join(" · ");
      kort.append(foto, titel, detaljer);
      const linktekst = document.createElement("p");
      linktekst.className = "kort-link";
      linktekst.textContent = "Se dyret og flere billeder";
      kort.append(linktekst);
      if (type !== "breeding" && d.updated_at) {
        const dato = document.createElement("p");
        dato.className = "opdateret";
        dato.textContent = "Opdateret d. " + d.updated_at.split("-").reverse().join(".");
        kort.append(dato);
      }
      gruppe.append(kort);
    });
  } catch (error) {
    console.error(error);
    gruppe.textContent = "Dyrene kunne ikke indlæses. Prøv igen senere.";
  }
});

function tilfældigBilledkandidat(dyr) {
  const kandidater = dyr.flatMap(d => (d.photos || []).map(sti => ({ dyr: d, sti })));
  if (!kandidater.length) {
    return dyr.filter(d => d.image).map(d => ({ dyr: d, sti: d.image }));
  }
  return kandidater;
}

document.querySelectorAll("[data-front-breed]").forEach(async kort => {
  const breed = kort.dataset.frontBreed;
  const type = kort.dataset.frontType;
  const foto = kort.querySelector("[data-front-photo]");
  try {
    const salgData = await hentDyr(type);
    let kandidater = tilfældigBilledkandidat(
      salgData.animals.filter(d => d.breed === breed && d.status === "Til salg")
    );

    if (!kandidater.length) {
      const avlsData = await hentDyr("breeding");
      kandidater = tilfældigBilledkandidat(avlsData.animals.filter(d => d.breed === breed));
    }

    if (!kandidater.length) {
      foto.textContent = "Billede kommer";
      return;
    }

    const valgt = kandidater[Math.floor(Math.random() * kandidater.length)];
    const billede = document.createElement("img");
    billede.src = valgt.sti;
    billede.alt = valgt.dyr.name + " – " + breed;
    foto.replaceWith(billede);
  } catch (error) {
    console.error(error);
    foto.textContent = "Billedet kunne ikke indlæses.";
  }
});
