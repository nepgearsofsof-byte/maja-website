const pageEditors = document.querySelectorAll(".page-editor");
let pageEditorGeneration = 0;

function resetPageEditors() {
  pageEditorGeneration++;
  pageEditors.forEach(editor => {
    editor.open = false;
    delete editor.dataset.loaded;
    editor.querySelector(".page-editor-fields").replaceChildren();
    editor.querySelector('button[type="submit"]').disabled = true;
  });
}

pageEditors.forEach(editor => {
  const form = editor.querySelector("form");
  const fields = editor.querySelector(".page-editor-fields");
  const save = form.querySelector('button[type="submit"]');

  editor.addEventListener("toggle", async () => {
    if (!editor.open || editor.dataset.loaded || editor.dataset.loading) return;
    editor.dataset.loading = "true";
    const generation = pageEditorGeneration;
    fields.textContent = "Indlæser sidetekst...";
    try {
      const [response, content] = await Promise.all([
        fetch(editor.dataset.pageFile, { cache: "no-store" }),
        api("page-content&page=" + encodeURIComponent(editor.dataset.editorPage))
      ]);
      if (!response.ok) throw new Error("Kunne ikke hente sidens tekstfelter.");
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      if (generation !== pageEditorGeneration) return;
      const elements = page.querySelectorAll("[data-page-text]");
      if (!elements.length) throw new Error("Siden indeholder ingen tekstfelter.");
      fields.replaceChildren();
      let section = null;
      elements.forEach(element => {
        const currentSection = element.closest("section");
        if (currentSection && currentSection !== section) {
          section = currentSection;
          const heading = document.createElement("h3");
          heading.textContent = currentSection.querySelector("h1, h2")?.textContent || "Kontaktoplysninger";
          fields.append(heading);
        }
        const label = document.createElement("label");
        label.textContent = /^H[1-4]$/.test(element.tagName) ? "Overskrift" :
          element.tagName === "LI" ? "Punkt" : element.tagName === "A" ? "Linktekst" : "Tekst";
        const input = document.createElement("textarea");
        input.name = element.dataset.pageText;
        input.rows = element.textContent.length > 100 ? 4 : 2;
        input.maxLength = 1000;
        input.required = true;
        input.value = Object.prototype.hasOwnProperty.call(content.text, input.name) ? content.text[input.name] : element.textContent;
        label.append(input);
        fields.append(label);
        if (element.dataset.pageLink) {
          const linkLabel = document.createElement("label");
          linkLabel.textContent = "Linkadresse (tel:, mailto: eller https://)";
          const link = document.createElement("input");
          link.type = "text";
          link.name = element.dataset.pageLink;
          link.dataset.pageLink = "";
          link.maxLength = 2000;
          link.required = true;
          link.value = Object.prototype.hasOwnProperty.call(content.links, link.name) ? content.links[link.name] : element.getAttribute("href");
          linkLabel.append(link);
          fields.append(linkLabel);
        }
      });
      editor.dataset.loaded = "true";
      save.disabled = false;
    } catch (error) {
      if (generation !== pageEditorGeneration) return;
      fields.textContent = "Sideteksten kunne ikke indlæses. Luk og åbn redigeringen for at prøve igen.";
      visFejl(error);
    } finally {
      delete editor.dataset.loading;
    }
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const text = {};
    const links = {};
    fields.querySelectorAll("textarea").forEach(input => { text[input.name] = input.value; });
    fields.querySelectorAll("[data-page-link]").forEach(input => { links[input.name] = input.value; });
    save.disabled = true;
    try {
      await api("page-content&page=" + encodeURIComponent(editor.dataset.editorPage), {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, links })
      });
      besked.textContent = "Sideteksten er gemt.";
    } catch (error) { visFejl(error); }
    finally { save.disabled = false; }
  });
});
