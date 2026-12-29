// Only these static app documents may be loaded. Never forward history state,
// user-entered text, query strings or fragments to the host.
export const routes = new Map([
  ["index.html", "app"],
  ["transactions.html", "transactions"],
  ["accounts.html", "accounts"],
  ["goals.html", "goals"],
  ["categories.html", "categories"],
  ["analytics.html", "analytics"],
  ["data.html", "data"],
  ["settings.html", "settings"],
]);

export function viewLoader(initialFile, initialRoot) {
  const templates = new Map();
  const styles = new Map();
  const anchor = document.querySelector('link[href$="/glass.css"]');
  const pageStyles = (doc) =>
    Array.from(doc.querySelectorAll("link[rel=stylesheet]"), (l) =>
      l.getAttribute("href"),
    ).filter(
      (path) =>
        !["./css/style.css", "./css/glass.css", "./css/device.css"].includes(
          path,
        ),
    );
  const initialStyles = pageStyles(document);
  for (const link of document.querySelectorAll("link[rel=stylesheet]")) {
    const href = link.getAttribute("href");
    if (initialStyles.includes(href))
      styles.set(href, { link, ready: Promise.resolve() });
  }
  function prepareStyle(href) {
    if (!/^\.\/css\/[a-z]+\.css$/.test(href))
      throw Error("Invalid page stylesheet");
    if (!styles.has(href)) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.media = "not all";
      link.href = href;
      const ready = new Promise((resolve, reject) => {
        link.onload = resolve;
        link.onerror = () => {
          link.remove();
          styles.delete(href);
          reject(Error("Styles unavailable"));
        };
      });
      styles.set(href, { link, ready });
      anchor.before(link);
    }
    return styles.get(href).ready;
  }
  const clean = initialRoot.cloneNode(true);
  clean
    .querySelectorAll(".device-bar,#deviceError,#updateNotice")
    .forEach((node) => node.remove());
  templates.set(initialFile, {
    root: clean,
    title: document.title,
    css: initialStyles,
  });
  const pending = new Map();
  async function prepare(file) {
    if (!routes.has(file)) throw Error("Unknown page");
    if (!templates.has(file)) {
      const response = await fetch("./" + file, {
        method: "GET",
        credentials: "same-origin",
        referrerPolicy: "no-referrer",
      });
      if (!response.ok) throw Error("Page unavailable");
      const doc = new DOMParser().parseFromString(
        await response.text(),
        "text/html",
      );
      if (
        doc.querySelector("script[data-page]")?.dataset.page !==
        routes.get(file)
      )
        throw Error("Wrong page");
      const source = doc.getElementById("workspace");
      source.querySelector(".bottom-nav").remove();
      const root = document.createElement("div");
      root.className = "route-view";
      for (const child of source.children)
        root.append(document.importNode(child, true));
      templates.set(file, { root, title: doc.title, css: pageStyles(doc) });
    }
    await Promise.all(templates.get(file).css.map(prepareStyle));
  }
  function warm(file) {
    if (!pending.has(file))
      pending.set(
        file,
        prepare(file).catch((error) => {
          pending.delete(file);
          throw error;
        }),
      );
    return pending.get(file);
  }
  async function load(file) {
    await warm(file);
    const { root, title, css } = templates.get(file);
    return {
      root: root.cloneNode(true),
      title,
      activate() {
        for (const [path, { link }] of styles)
          link.media = css.includes(path) ? "all" : "not all";
      },
    };
  }
  return { load, warm };
}
