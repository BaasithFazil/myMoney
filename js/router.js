import { routes, viewLoader } from "./views.js";

const fileFor = (page) => [...routes].find(([, name]) => name === page)?.[0];
const moduleFor = (file) => import("./" + routes.get(file) + ".js");

export async function createRouter(options) {
  const { workspace, page, canNavigate } = options;
  const base = new URL("./", location.href);
  const history = window.history;
  let depth = history.state?.myMoneyDepth ?? 0;
  function previousPage() {
    const previous = history.state?.myMoneyPrevious;
    return routes.has(previous) ? previous : null;
  }
  function updateBackLink() {
    const link = root.querySelector(".back-link");
    if (!link) return;
    const previous = previousPage();
    link.href = new URL(previous || "index.html", base).href;
    link.setAttribute(
      "aria-label",
      previous ? "Back to previous screen" : "Back to home",
    );
  }
  const nav = workspace.querySelector(".bottom-nav");
  const links = [...nav.querySelectorAll("a")];
  const controls = [
    ...workspace.querySelectorAll(".device-bar,#deviceError,#updateNotice"),
  ];
  const notice = workspace.querySelector("#deviceError");
  const initial = fileFor(page);
  if (!initial) throw Error("Unknown screen");
  let file = initial,
    hash = location.hash,
    sequence = 0,
    pendingReturn = false;
  let root = document.createElement("div");
  root.className = "route-view";
  nav.remove();
  root.append(...workspace.childNodes);
  workspace.append(root, nav);
  const { load, warm } = viewLoader(file, root);
  const memory = new Map();
  function tabState(name) {
    if (!memory.has(name)) memory.set(name, { scroll: 0 });
    return memory.get(name);
  }
  function resolve(url) {
    if (
      url.origin !== base.origin ||
      url.search ||
      !url.pathname.startsWith(base.pathname)
    )
      return;
    const name = url.pathname.slice(base.pathname.length) || "index.html";
    // Netlify rewrites document links to extensionless paths.
    const file = name.endsWith(".html") ? name : name + ".html";
    return routes.has(file) ? file : undefined;
  }
  const index = (name) =>
    links.findIndex((link) => resolve(new URL(link.href)) === name);
  const indicator = document.createElement("span");
  indicator.className = "tab-indicator";
  indicator.setAttribute("aria-hidden", "true");
  nav.prepend(indicator);
  function highlight(name) {
    const active = index(name);
    nav.style.setProperty("--tab", Math.max(0, active));
    indicator.hidden = active === -1;
    links.forEach((link, i) => {
      link.classList.toggle("active", i === active);
      if (i === active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  }
  highlight(file);
  updateBackLink();
  history.scrollRestoration = "manual";
  let screen = await (
    await moduleFor(file)
  ).mount(root, { ...options, memory: tabState(file) });
  async function reveal() {
    if (hash === "#schedules") {
      const section = root.querySelector("#schedules");
      if (section) {
        section.open = true;
        section.scrollIntoView?.({ block: "start" });
      }
    }
    if (hash === "#transfer") await screen?.openTransfer?.();
  }
  function remember() {
    const state = tabState(file);
    state.scroll = window.scrollY;
    state.expanded = [...root.querySelectorAll("details[id][open]")].map(
      (d) => d.id,
    );
  }
  function animate(direction) {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    root.querySelector("main").animate?.(
      [
        {
          opacity: 0.4,
          transform: "translate3d(" + direction * 24 + "px,0,0)",
        },
        { opacity: 1, transform: "translate3d(0,0,0)" },
      ],
      { duration: 280, easing: "cubic-bezier(.22,.72,.26,1)" },
    );
  }
  async function go(url, pop = false, replace = false) {
    const target = resolve(url);
    if (!target) return;
    if (!canNavigate()) {
      pendingReturn = true;
      return;
    }
    const request = ++sequence;
    if (!pop && file === target && hash === url.hash) {
      highlight(file);
      workspace.removeAttribute("aria-busy");
      if (hash) await reveal();
      else
        window.scrollTo({
          top: 0,
          behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)")
            .matches
            ? "instant"
            : "smooth",
        });
      return;
    }
    remember();
    highlight(target);
    workspace.setAttribute("aria-busy", "true");
    notice.hidden = true;
    try {
      // Stage the next screen off-DOM. A rapid second tap supersedes this request.
      const [view, module] = await Promise.all([
        load(target),
        moduleFor(target),
      ]);
      if (request !== sequence || !canNavigate()) return;
      const memory = tabState(target);
      const next = await module.mount(view.root, { ...options, memory });
      if (request !== sequence || !canNavigate()) return;
      const nextDepth = pop ? (history.state?.myMoneyDepth ?? 0) : depth + 1;
      const direction =
        replace || nextDepth < depth
          ? -1
          : Math.sign(index(target) - index(file)) || 1;
      // Keep history reloadable from the service worker's cached HTML files.
      const destination = new URL(target + url.hash, base).href;
      if (replace) history.replaceState(null, "", destination);
      else if (!pop)
        history.pushState(
          { myMoneyPrevious: file, myMoneyDepth: nextDepth },
          "",
          destination,
        );
      depth = replace ? 0 : nextDepth;
      for (const dialog of root.querySelectorAll("dialog[open]"))
        dialog.close();
      view.root.querySelector("header").after(...controls);
      for (const id of memory.expanded || []) {
        const details = view.root.querySelector("#" + id);
        if (details) details.open = true;
      }
      view.activate();
      root.replaceWith(view.root);
      root = view.root;
      updateBackLink();
      file = target;
      hash = url.hash;
      screen = next;
      document.title = view.title;
      const title = root.querySelector("h1");
      if (title) {
        title.tabIndex = -1;
        title.focus({ preventScroll: true });
      }
      window.scrollTo(0, memory.scroll);
      animate(direction);
      await reveal();
    } catch {
      if (request !== sequence) return;
      highlight(file);
      if (pop) history.replaceState(null, "", new URL(file + hash, base).href);
      notice.textContent =
        "Unable to open this page. Check your connection and try again.";
      notice.hidden = false;
    } finally {
      if (request === sequence) workspace.removeAttribute("aria-busy");
    }
  }
  // Use the time between touch-down and click to prepare only public assets.
  workspace.addEventListener(
    "pointerdown",
    (event) => {
      if (!canNavigate()) return;
      const link = event.target.closest("a[href]");
      const target = link && resolve(new URL(link.href));
      if (target && target !== file)
        Promise.all([warm(target), moduleFor(target)]).catch(() => {});
    },
    { passive: true },
  );
  workspace.addEventListener("click", (event) => {
    const link = event.target.closest("a[href]");
    if (
      !link ||
      event.defaultPrevented ||
      event.button ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey ||
      link.target ||
      link.hasAttribute("download")
    )
      return;
    const url = new URL(link.href);
    if (!resolve(url)) return;
    event.preventDefault();
    if (link.classList.contains("back-link")) {
      if (workspace.hasAttribute("aria-busy")) return;
      if (previousPage()) {
        workspace.setAttribute("aria-busy", "true");
        history.back();
      } else void go(url, false, true);
    } else void go(url);
  });
  window.addEventListener("popstate", () => go(new URL(location.href), true));
  return {
    suspend() {
      sequence++;
      workspace.removeAttribute("aria-busy");
      highlight(file);
    },
    async resume() {
      if (pendingReturn) {
        pendingReturn = false;
        await go(new URL(location.href), true);
      } else await reveal();
    },
  };
}
