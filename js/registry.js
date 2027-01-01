/*
 * Registry page. Draws the catalogue from data/registry.json, the copy of the HydroCouple
 * Registry index that is served with this site. It makes no request to any other server.
 *
 * Listings are written by their authors, so every value is placed as text, never as markup,
 * and a link is only made from an https address.
 */
(function () {
  "use strict";

  var TIER_BADGE = { "built-in": "flagship-badge", "bundled": "available", "official": "available", "verified": "standard", "community": "planned" };
  var REGISTRY_REPOSITORY = "https://github.com/HydroCouple/hydrocouple.registry";

  var index = null;
  var state = { tier: "", kind: "", fn: "", domain: "", keyword: "", q: "", id: decodeURIComponent(location.hash.slice(1)) };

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

  /**
   * The tags of a listing. The registry sets the tier; the author sets the rest. `list` is the
   * index's list of names, which keywords do not have.
   */
  var TAGS = {
    tier: { list: "tiers", of: function (c) { return [c.tier]; } },
    kind: { list: "kinds", of: function (c) { return c.manifest.parts.map(function (part) { return part.kind; }); } },
    fn: { list: "functions", of: function (c) { return [c["function"]]; } },
    domain: { list: "domains", of: function (c) { return c.domains; } },
    keyword: { list: "", of: function (c) { return c.keywords; } }
  };

  function matches(component) {
    for (var tag in TAGS) {
      if (state[tag] && TAGS[tag].of(component).indexOf(state[tag]) < 0) return false;
    }
    var q = state.q.trim().toLowerCase();
    if (!q) return true;
    var m = component.manifest;
    var text = [component.id, m.caption, m.description, m.vendor, component.keywords.join(" "), kinds(component).join(" ")];
    return text.join(" ").toLowerCase().indexOf(q) >= 0;
  }

  function count(tag, value) {
    return index.components.filter(function (c) { return TAGS[tag].of(c).indexOf(value) >= 0; }).length;
  }

  function chips(host, tag, onlyUsed) {
    var list = TAGS[tag].list;
    host.textContent = "";
    var entries = [["", "All", index.components.length]];
    var names = Object.keys(index.categories[list]);
    if (list === "tiers") {
      // The index lists the tiers alphabetically; show them from most to least checked.
      names = Object.keys(TIER_BADGE).filter(function (t) { return names.indexOf(t) >= 0; })
        .concat(names.filter(function (t) { return !(t in TIER_BADGE); }));
    }
    names.forEach(function (name) {
      var n = count(tag, name);
      if (n || !onlyUsed) entries.push([name, label(list, name), n]);
    });
    entries.forEach(function (entry) {
      var chip = el("button", "reg-chip", entry[1] + " (" + entry[2] + ")");
      chip.type = "button";
      chip.disabled = entry[2] === 0;
      chip.setAttribute("aria-pressed", String(state[tag] === entry[0]));
      chip.addEventListener("click", function () { state[tag] = entry[0]; draw(); });
      host.appendChild(chip);
    });
  }

  /** Buttons for a listing's own tags. Each shows the listings that share it. */
  function tags(component) {
    var box = el("div", "reg-chips");
    ["kind", "fn", "domain", "keyword"].forEach(function (tag) {
      TAGS[tag].of(component).filter(function (value, i, all) { return all.indexOf(value) === i; }).forEach(function (value) {
        var name = TAGS[tag].list ? label(TAGS[tag].list, value) : value;
        var on = state[tag] === value;
        var chip = el("button", "reg-chip reg-tag" + (tag === "keyword" ? " reg-keyword" : ""), name);
        chip.type = "button";
        chip.setAttribute("aria-pressed", String(on));
        chip.title = on ? "Stop filtering by " + name : "Show listings tagged " + name;
        chip.addEventListener("click", function () { state[tag] = on ? "" : value; draw(); });
        box.appendChild(chip);
      });
    });
    return box;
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

  var PACKAGES = {
    pip: { server: "PyPI", command: "pip install " },
    npm: { server: "npm", command: "npm install " }
  };

  /** A package's install command, its page, and what the registry found out about its source. */
  function packageItem(component, install) {
    var kind = PACKAGES[install.method];
    if (!kind) return null;
    var item = el("li");
    item.appendChild(el("code", "reg-command", kind.command + install.requirement));
    var found = (component.packages || []).filter(function (p) { return p.requirement === install.requirement; })[0];
    if (!found) {
      item.appendChild(el("span", "", "The registry could not check this package."));
      return item;
    }
    item.appendChild(link(found.page, "See it on " + kind.server));
    item.appendChild(el("span", "reg-source", found.source === "confirmed"
      ? "Source confirmed: " + kind.server + " recorded that the listed repository published it."
      : "Source stated: the package says it comes from the listed repository."));
    return item;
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
      var item = part.install && packageItem(component, part.install);
      if (item) files.appendChild(item);
    });
    if (files.children.length) {
      if (component.manifest.parts.some(function (part) { return (part.artifacts || []).length; })) {
        box.appendChild(el("span", "", "Files come from the author's own release. Check each download against its checksum."));
      }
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
    fact(facts, "Tags", tags(component));
    fact(facts, "Licence", m.license);
    fact(facts, "Version", m.version);
    fact(facts, "Vendor", m.vendor);
    fact(facts, "Maintainers", component.maintainers.join(", "));
    fact(facts, "Source", link(component.repository, component.repository.replace("https://github.com/", "")));
    if (m.url) fact(facts, "Project page", link(m.url, m.url.replace("https://", "")));
    if (m.documentation) fact(facts, "Documentation", link(m.documentation, m.documentation.replace("https://", "")));
    if (m.citation) fact(facts, "Citation", link(m.citation, "How to cite"));
    host.appendChild(facts);
    [openInBrowser(component), howToGet(component), testResults(component)].forEach(function (box) {
      if (box) host.appendChild(box);
    });
  }

  function draw() {
    chips($("reg-tiers"), "tier", false);
    chips($("reg-kinds"), "kind", true);
    chips($("reg-functions"), "fn", true);
    chips($("reg-domains"), "domain", true);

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
    if (state.keyword) {
      var clear = el("button", "reg-chip reg-clear", "Keyword: " + state.keyword + " \u00d7");
      clear.type = "button";
      clear.setAttribute("aria-label", "Stop filtering by keyword " + state.keyword);
      clear.addEventListener("click", function () { state.keyword = ""; draw(); });
      $("reg-count").appendChild(clear);
    }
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
