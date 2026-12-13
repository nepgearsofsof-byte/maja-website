async function indlæsSidetekst() {
  try {
    const response = await fetch("api/index.php?action=page-content&page=" + encodeURIComponent(document.body.dataset.contentPage));
    if (!response.ok) throw new Error("Kunne ikke hente sidens gemte tekst.");
    const content = await response.json();
    document.querySelectorAll("[data-page-text]").forEach(element => {
      const key = element.dataset.pageText;
      if (Object.prototype.hasOwnProperty.call(content.text, key)) element.textContent = content.text[key];
    });
    document.querySelectorAll("[data-page-link]").forEach(element => {
      const key = element.dataset.pageLink;
      if (Object.prototype.hasOwnProperty.call(content.links, key)) element.setAttribute("href", content.links[key]);
    });
  } catch (error) {
    console.error(error);
    const warning = document.createElement("p");
    warning.className = "page-content-error";
    warning.setAttribute("role", "alert");
    warning.textContent = "Den gemte sidetekst kunne ikke indlæses. Prøv igen senere.";
    document.body.prepend(warning);
  }
}

indlæsSidetekst();
