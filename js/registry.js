/*
 * Registry page. Draws the catalogue from data/registry.json, the copy of the HydroCouple
 * Registry index that is served with this site. It makes no request to any other server.
 *
 * Listings are written by their authors, so every value is placed as text, never as markup,
 * and a link is only made from an https address.
 */
(function () {
  "use strict";

  var TIER_BADGE = { "built-in": "flagship-badge", "bundled": "available", "verified": "standard", "community": "planned" };
  var REGISTRY_REPOSITORY = "https://github.com/HydroCouple/hydrocouple.registry";

  var index = null;
  var state = { tier: "", fn: "", q: "", id: decodeURIComponent(location.hash.slice(1)) };

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function link(href, text) {
    if (typeof href !== "string" || href.indexOf("https://") !== 0) return document.createTextNode(text);
    var a = el("a", "", text);
    a.href = href;
    a.rel = "noopener";
    return a;
  }

  function label(list, key) {
    var item = index.categories[list][key];
    return item ? item.label : key;
  }

  function kinds(component) {
    var seen = [];
    component.manifest.parts.forEach(function (part) {
      var name = label("kinds", part.kind);
      if (seen.indexOf(name) < 0) seen.push(name);
    });
    return seen;
  }

  function matches(component) {
    if (state.tier && component.tier !== state.tier) return false;
    if (state.fn && component["function"] !== state.fn) return false;
    var q = state.q.trim().toLowerCase();
    if (!q) return true;
    var m = component.manifest;
    var text = [component.id, m.caption, m.description, m.vendor, component.keywords.join(" "), kinds(component).join(" ")];
    return text.join(" ").toLowerCase().indexOf(q) >= 0;
  }

  function count(key, value) {
    return index.components.filter(function (c) { return c[key] === value; }).length;
  }

  function chips(host, list, key, stateKey, onlyUsed) {
    host.textContent = "";
    var entries = [["", "All", index.components.length]];
    var names = Object.keys(index.categories[list]);
    if (list === "tiers") {
      // The index lists the tiers alphabetically; show them from most to least checked.
      names = Object.keys(TIER_BADGE).filter(function (t) { return names.indexOf(t) >= 0; })
        .concat(names.filter(function (t) { return !(t in TIER_BADGE); }));
    }
    names.forEach(function (name) {
      var n = count(key, name);
      if (n || !onlyUsed) entries.push([name, label(list, name), n]);
    });
    entries.forEach(function (entry) {
      var chip = el("button", "reg-chip", entry[1] + " (" + entry[2] + ")");
      chip.type = "button";
      chip.disabled = entry[2] === 0;
      chip.setAttribute("aria-pressed", String(state[stateKey] === entry[0]));
      chip.addEventListener("click", function () { state[stateKey] = entry[0]; draw(); });
      host.appendChild(chip);
    });
  }

  function card(component, selected) {
    var m = component.manifest;
    var node = el("button", "reg-card");
    node.type = "button";
    node.setAttribute("aria-pressed", String(selected));
    node.appendChild(el("span", "badge " + (TIER_BADGE[component.tier] || "planned"), label("tiers", component.tier)));
    node.appendChild(el("h3", "", m.caption));
    node.appendChild(el("span", "reg-id", component.id));
    node.appendChild(el("p", "", m.description));
    node.appendChild(el("span", "reg-meta", kinds(component).join(", ") + " · " + m.license + " · " + m.version));
    node.addEventListener("click", function () {
      state.id = component.id;
      history.replaceState(null, "", "#" + encodeURIComponent(component.id));
      draw();
      if (window.matchMedia("(max-width: 900px)").matches) $("reg-detail").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return node;
  }

  function fact(list, name, value) {
    if (value == null || value === "") return;
    list.appendChild(el("dt", "", name));
    var dd = el("dd");
    dd.appendChild(typeof value === "string" ? document.createTextNode(value) : value);
    list.appendChild(dd);
  }

  function megabytes(bytes) {
    return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";
  }

  /** A part that runs in the browser, for each one the listing has. */
  function browserTools(component) {
    return component.manifest.parts.filter(function (part) {
      return part.kind === "web-app" && typeof part.launch === "string" && part.launch.indexOf("https://") === 0;
    });
  }

  function openInBrowser(component) {
    var tools = browserTools(component);
    if (!tools.length) return null;
    var box = el("div", "reg-get");
    box.appendChild(el("strong", "", "Use it in your browser"));
    box.appendChild(el("span", "", "Nothing to install. The page belongs to the author and can change without a new release."));
    tools.forEach(function (part) {
      var open = link(part.launch, "Open the tool");
      open.className = "btn btn-primary reg-open";
      box.appendChild(open);
      box.appendChild(el("span", "reg-sha", part.launch));
    });
    return box;
  }

  function testResults(component) {
    var results = component.manifest.testResults;
    if (!Array.isArray(results) || !results.length) return null;
    var box = el("div", "reg-get");
    box.appendChild(el("strong", "", "Test results"));
    box.appendChild(el("span", "", "Reported by the author for version " + component.manifest.version + ". The registry has not checked them."));
    var list = el("ul");
    results.forEach(function (result) {
      var item = el("li");
      item.appendChild(link(result.url, "Tested with " + result.testedWith));
      list.appendChild(item);
    });
    box.appendChild(list);
    return box;
  }

  function howToGet(component) {
    // A built-in part has nothing to download; its tier description already says so.
    if (component.tier === "built-in") return null;
    var box = el("div", "reg-get");
    box.appendChild(el("strong", "", "How to get it"));
    var files = el("ul");
    component.manifest.parts.forEach(function (part) {
      (part.artifacts || []).forEach(function (artifact) {
        var item = el("li");
        var where = artifact.platform === "any" ? "Any platform" : artifact.platform + (artifact.arch ? " " + artifact.arch : "");
        item.appendChild(link(artifact.url, where + ", " + megabytes(artifact.size)));
        item.appendChild(el("span", "reg-sha", "SHA-256 " + artifact.sha256));
        files.appendChild(item);
      });
      if (part.install && part.install.method === "pip") {
        files.appendChild(el("li", "", "Python package: " + part.install.requirement));
      }
    });
    if (files.children.length) {
      box.appendChild(el("span", "", "Files come from the author's own release. Check each download against its checksum."));
      box.appendChild(files);
    } else if (browserTools(component).length) {
      return null; // It opens in the browser and has no files; openInBrowser() says so.
    } else {
      box.appendChild(link(component.repository + "/releases", "See the releases in its repository"));
    }
    return box;
  }

  function detail(component) {
    var host = $("reg-detail");
    host.textContent = "";
    host.hidden = !component;
    if (!component) return;
    var m = component.manifest;
    host.appendChild(el("h2", "", m.caption));
    host.appendChild(el("span", "reg-id", component.id));
    var tier = el("div", "reg-tier");
    tier.appendChild(el("span", "badge " + (TIER_BADGE[component.tier] || "planned"), label("tiers", component.tier)));
    tier.appendChild(el("span", "", (index.categories.tiers[component.tier] || {}).description || ""));
    host.appendChild(tier);
    host.appendChild(el("p", "", m.description));

    var facts = el("dl", "reg-facts");
    fact(facts, "Kind", kinds(component).join(", "));
    fact(facts, "Function", label("functions", component["function"]));
    fact(facts, "Domains", component.domains.map(function (d) { return label("domains", d); }).join(", "));
    fact(facts, "Licence", m.license);
    fact(facts, "Version", m.version);
    fact(facts, "Vendor", m.vendor);
    fact(facts, "Maintainers", component.maintainers.join(", "));
    fact(facts, "Source", link(component.repository, component.repository.replace("https://github.com/", "")));
    if (m.url) fact(facts, "Project page", link(m.url, m.url.replace("https://", "")));
    if (m.citation) fact(facts, "Citation", link(m.citation, "How to cite"));
    host.appendChild(facts);
    [openInBrowser(component), howToGet(component), testResults(component)].forEach(function (box) {
      if (box) host.appendChild(box);
    });
  }

  function draw() {
    chips($("reg-tiers"), "tiers", "tier", "tier", false);
    chips($("reg-functions"), "functions", "function", "fn", true);

    var shown = index.components.filter(matches);
    var selected = shown.filter(function (c) { return c.id === state.id; })[0] || shown[0] || null;
    var list = $("reg-list");
    list.textContent = "";
    shown.forEach(function (component) { list.appendChild(card(component, component === selected)); });
    if (!shown.length) list.appendChild(el("div", "reg-empty", "Nothing matches. Clear the search or choose All."));

    var total = index.components.length;
    $("reg-count").textContent = shown.length === total
      ? total + (total === 1 ? " listing" : " listings")
      : shown.length + " of " + total + " listings";
    detail(selected);
  }

  /** Most checked first, in the order of TIER_BADGE; the index's own order within a tier. */
  function byTier(a, b) {
    var order = Object.keys(TIER_BADGE);
    function rank(component) {
      var place = order.indexOf(component.tier);
      return place < 0 ? order.length : place;
    }
    return rank(a) - rank(b);
  }

  function start(data) {
    index = data;
    index.components.sort(byTier);
    $("reg-controls").hidden = false;
    $("reg-q").addEventListener("input", function (event) { state.q = event.target.value; draw(); });
    var built = $("reg-built");
    built.appendChild(document.createTextNode("This copy of the catalogue was built on " + index.generated + " from "));
    built.appendChild(link(REGISTRY_REPOSITORY, "HydroCouple/hydrocouple.registry"));
    built.appendChild(document.createTextNode("."));
    draw();
  }

  function failed() {
    var status = $("reg-count");
    status.textContent = "The catalogue could not be loaded. It is also in the ";
    status.appendChild(link(REGISTRY_REPOSITORY, "registry repository"));
    status.appendChild(document.createTextNode("."));
  }

  fetch("data/registry.json")
    .then(function (response) { if (!response.ok) throw new Error(response.status); return response.json(); })
    .then(function (data) {
      if (!data || data.schema !== "hydrocouple.registry-index/1" || !Array.isArray(data.components)) throw new Error("not an index");
      start(data);
    })
    .catch(failed);
})();
