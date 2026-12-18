const workDialog = document.querySelector("#work-dialog");
const infoDialog = document.querySelector("#info-dialog");
const image = document.querySelector("#work-image");
const inquiries = document.querySelector("#inquiries");
const email = inquiries.getAttribute("href");

document.querySelector("#year").textContent = new Date().getFullYear();

document.querySelectorAll(".work-open").forEach(button => {
  button.addEventListener("click", () => {
    const preview = button.querySelector("img");
    const id = "WERK-" + button.dataset.work;
    image.src = preview.src;
    image.alt = preview.alt;
    document.querySelector("#work-id").textContent = id;
    inquiries.href = email + "?subject=" + encodeURIComponent("Vraag over " + id);
    workDialog.showModal();
  });
});

document.querySelector("#open-info").addEventListener("click", () => infoDialog.showModal());

for (const dialog of [workDialog, infoDialog]) {
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) {
      dialog.close();
    }
  });
}
