const demo = document.querySelector("#demo");
const status = document.querySelector("#route-status");
const routes = {
  work: { domain: "docs.google.com", profile: "Work" },
  personal: { domain: "youtube.com", profile: "Personal" },
};

// This preview illustrates example rules; it never accesses Chrome or opens links.
demo.querySelectorAll("[data-route]").forEach((button) => {
  button.addEventListener("click", () => {
    const key = button.dataset.route;
    const route = routes[key];
    if (!route) return;
    demo.dataset.active = key;
    demo.querySelectorAll("[data-route]").forEach((choice) => {
      choice.setAttribute("aria-pressed", String(choice === button));
    });
    const domain = document.createElement("strong");
    domain.textContent = route.domain;
    const profile = document.createElement("strong");
    profile.textContent = route.profile;
    status.replaceChildren(domain, " → ", profile, " profile");
  });
});
