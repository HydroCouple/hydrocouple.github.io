/* Nightly benchmark status for benchmarks.html.
 *
 * Starts from data/benchmark-runs.json (committed with the site), then reads any newer run from the
 * benchmark-data branch of HydroCouple/openswmm.engine.benchmarks and redraws. If GitHub cannot be
 * reached the copy stays on screen, dated. No libraries.
 */
(function () {
  "use strict";
  var REPO = "HydroCouple/openswmm.engine.benchmarks";
  var LIST = "https://api.github.com/repos/" + REPO + "/contents/runs?ref=benchmark-data";
  var RAW = "https://raw.githubusercontent.com/" + REPO + "/benchmark-data/runs/";
  var NEW_ENGINE = "openswmm-v6", OLD_ENGINE = "swmm-5.3.0";
  var MAX_FETCH = 30;

  // What each suite checks, in the order the table lists them.
  var SUITES = {
    "parity": ["Legacy parity", "Every corpus model in SWMM 5.3.0 and OpenSWMM 6.0; each run is a check, and so is each comparison"],
    "swashes": ["SWASHES", "Published exact solutions of the shallow-water equations"],
    "analytical/hydraulic_jumps": ["Hydraulic jumps", "Exact jump positions and depths, 2D full shallow-water solver"],
    "analytical/momentum2d": ["2D momentum", "Exact solutions for 2D momentum transport"],
    "analytical/manufactured": ["Manufactured solutions", "Closed-form source terms with known answers"],
    "quality/reactions": ["Water-quality reactions", "Exact reaction kinetics for each transport method"],
    "transitions": ["Flow transitions", "Free-surface to pressurized flow in pipes"],
    "coupling": ["1D/2D coupling", "Exchange of water between the sewer and the surface"],
    "uk_2d": ["UK 2D benchmarks", "Environment Agency 2D flood-model tests, against stored baselines"],
    "uk_river": ["UK river benchmarks", "Environment Agency river and floodplain tests, against stored baselines"]
  };

  var $ = function (id) { return document.getElementById(id); };
  var fmt = function (n) { return Math.round(n).toLocaleString("en-US"); };
  var esc = function (s) {
    return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; });
  };
  var day = function (iso, opts) {
    return new Date(iso).toLocaleDateString("en-US", Object.assign({ month: "short", day: "numeric", timeZone: "UTC" }, opts || {}));
  };
  var duration = function (s) {
    if (s == null || s <= 0) return "–";
    if (s < 90) return s.toFixed(s < 10 ? 1 : 0) + " s";
    if (s < 5400) return Math.round(s / 60) + " min";
    return (s / 3600).toFixed(1) + " h";
  };

  /* The fields the page uses. Keep in step with compact() in data/benchmark_snapshot.py. */
  function compact(run) {
    return {
      id: run.id, url: run.url, started: run.started, description: run.description || "",
      sha: run.engine.sha, sha_full: run.engine.sha_full || "", ref: run.engine.ref,
      groups: run.groups.map(function (g) {
        var e = {};
        Object.keys(g.engines).forEach(function (k) {
          e[k] = { runs: g.engines[k].runs, passed: g.engines[k].passed, wall_total: g.engines[k].wall_total, wall_median: g.engines[k].wall_median };
        });
        return { suite: g.suite, platform: g.platform, cells: g.cells, verdicts: g.verdicts, gating: g.gating, engines: e };
      })
    };
  }

  /* Verdicts of some groups, folded into what a reader needs. "failing" is the suite's own gate
     count: results that are neither passing nor on the list of known, accepted differences. */
  function tally(groups) {
    var t = { total: 0, passed: 0, known: 0, notRun: 0, failing: 0, wall: 0 };
    groups.forEach(function (g) {
      var v = g.verdicts, n = function (k) { return v[k] || 0; };
      t.total += g.cells;
      t.passed += n("PASS") + n("BASELINE-PASS");
      t.known += n("XFAIL");
      t.notRun += n("SKIP") + n("UNAVAILABLE");
      t.failing += g.gating || 0;
      Object.keys(g.engines).forEach(function (k) { t.wall += g.engines[k].wall_total || 0; });
    });
    // Suites count an unavailable or erroring result their own way; whatever the gate took is not "not run".
    t.notRun = Math.max(0, t.total - t.passed - t.known - t.failing);
    return t;
  }

  // The three outcomes of a check that ran, in the order every bar stacks them.
  var PARTS = [["passed", "passed", "Ran cleanly, or matched its reference or stored baseline"],
    ["known", "known differences", "Documented mismatches, and models both engines reject"],
    ["failing", "failing", ""]];
  var COLOR = { passed: "var(--bm-pass)", known: "var(--bm-known)", failing: "var(--bm-fail)" };

  /* A share that never rounds a few failures away, nor a near miss up to 100%. */
  function share(part, whole) {
    if (!whole || !part) return "0%";
    if (part === whole) return "100%";
    var p = 100 * part / whole;
    return p < 0.1 ? "<0.1%" : p > 99.9 ? ">99.9%" : p.toFixed(1) + "%";
  }

  function bar(t) {
    var ran = t.passed + t.known + t.failing;
    if (!ran) return "Not run";
    return '<div class="bm-bar" role="img" aria-label="' + PARTS.map(function (p) { return fmt(t[p[0]]) + " " + p[1]; }).join(", ") + '">' +
      PARTS.map(function (p) { return t[p[0]] ? '<i class="' + p[0] + '" style="flex-grow:' + t[p[0]] + '"></i>' : ""; }).join("") + "</div>";
  }

  /* Parity records one check per engine run and one per comparison, so the comparisons that
     matched are its passes less the clean runs. */
  function matched(groups) {
    var n = 0;
    groups.forEach(function (g) {
      if (g.suite !== "parity") return;
      n += g.verdicts.PASS || 0;
      Object.keys(g.engines).forEach(function (k) { n -= g.engines[k].passed; });
    });
    return n > 0 ? ". OpenSWMM 6.0 matched SWMM 5.3.0 in " + fmt(n) + " model comparisons." : "";
  }

  function failingDetail(groups, failing) {
    if (!failing) return "The nightly passed";
    var v = {};
    groups.forEach(function (g) { Object.keys(g.verdicts).forEach(function (k) { v[k] = (v[k] || 0) + g.verdicts[k]; }); });
    return [["BASELINE-FAIL", "moved from a stored baseline"], ["FAIL", "outside tolerance"], ["ERROR", "stopped with an error"],
      ["XPASS", "listed as a known difference but now passing"]]
      .filter(function (x) { return v[x[0]]; }).map(function (x) { return fmt(v[x[0]]) + " " + x[1]; }).join(", ") +
      ". Any failing check marks the whole nightly as failed.";
  }

  function parity(run, platform) {
    var g = run.groups.filter(function (x) { return x.suite === "parity" && x.platform === platform; })[0];
    if (!g || !g.engines[NEW_ENGINE] || !g.engines[OLD_ENGINE]) return null;
    var a = g.engines[NEW_ENGINE], b = g.engines[OLD_ENGINE];
    if (!a.wall_total || !b.wall_total) return null;
    return { neu: a.wall_total, old: b.wall_total, ratio: a.wall_total / b.wall_total, runs: a.runs, verdicts: g.verdicts };
  }

  // ---------------------------------------------------------------- tiles and table
  function drawLatest(runs, live) {
    var run = runs[runs.length - 1], t = tally(run.groups), ran = t.passed + t.known + t.failing;
    $("bm-state").innerHTML = "<strong>" + fmt(t.passed) + " of " + fmt(ran) + " checks passed</strong>" +
      '<span class="bm-sub">Nightly of ' + day(run.started, { year: "numeric" }) + " · engine " +
      '<a href="https://github.com/HydroCouple/openswmm.engine/commit/' + esc((run.sha_full || run.sha).replace(/-dirty$/, "")) + '">' + esc(run.ref + "@" + run.sha) + "</a> · " +
      '<a href="' + esc(run.url) + '">build log</a></span>' + bar(t) +
      '<div class="bm-key">' + PARTS.map(function (p) {
        return '<div><i class="' + p[0] + '"></i><b>' + fmt(t[p[0]]) + " " + p[1] + " · " + share(t[p[0]], ran) + "</b>" +
          (p[0] === "failing" ? failingDetail(run.groups, t.failing) : p[2] + (p[0] === "passed" ? matched(run.groups) : "")) + "</div>";
      }).join("") + "</div>" +
      '<span class="bm-sub" style="margin-top:16px">' + fmt(t.notRun) + " more were not run: skipped, or no engine or reference data for them. " +
      "The run took " + duration(t.wall) + " of engine time on Linux and Windows.</span>";

    var names = Object.keys(SUITES);
    run.groups.forEach(function (g) { if (names.indexOf(g.suite) < 0) names.push(g.suite); });
    $("bm-suites").innerHTML = names.map(function (s) {
      var gs = run.groups.filter(function (g) { return g.suite === s; });
      if (!gs.length) return "";
      var x = tally(gs), info = SUITES[s] || [s, ""];
      return "<tr><th scope=\"row\">" + esc(info[0]) + "<small>" + esc(info[1]) + "</small></th>" +
        "<td>" + bar(x) + "</td>" +
        '<td class="num">' + fmt(x.passed) + '</td><td class="num">' + fmt(x.known) + '</td><td class="num">' +
        (x.failing ? "<strong>" + fmt(x.failing) + "</strong>" : "0") + '</td><td class="num">' + fmt(x.notRun) +
        '</td><td class="num">' + duration(x.wall) + "</td></tr>";
    }).join("");
    $("bm-fresh").textContent = live
      ? "Live from the nightly record. " + runs.length + " nightlies on file since " + day(runs[0].started) + "."
      : "Showing the copy published with this site (latest run " + day(run.started, { year: "numeric" }) + "). The dashboard has the newest results.";
  }

  // ---------------------------------------------------------------- charts
  function ticks(max, n) {
    var raw = max / n, mag = Math.pow(10, Math.floor(Math.log10(raw))), step = [1, 2, 2.5, 5, 10].map(function (m) { return m * mag; })
      .filter(function (s) { return s >= raw; })[0], out = [];
    for (var v = 0; v < max + step * 0.999; v += step) out.push(+v.toFixed(6));
    return out;
  }

  /* One chart frame: columns or lines over the nightlies, with a hover readout per night.
     opt: {el, label, runs, series:[{name,color,values}] (bars stack them, first at the bottom), yTicks, yFmt, bars, reference:{value,label}, tip(i)} */
  function chart(opt) {
    var box = $(opt.el), W = Math.max(300, box.clientWidth), H = 270, m = { l: 46, r: opt.bars ? 58 : 74, t: 26, b: 30 };
    var n = opt.runs.length, iw = W - m.l - m.r, ih = H - m.t - m.b;
    var y0 = opt.yTicks[0], y1 = opt.yTicks[opt.yTicks.length - 1];
    var y = function (v) { return m.t + ih * (1 - (v - y0) / (y1 - y0)); };
    var slot = iw / n, x = function (i) { return m.l + slot * (i + 0.5); };
    var s = ['<svg viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(opt.label) + '">'];
    opt.yTicks.forEach(function (v) {
      s.push('<line class="grid" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + y(v) + '" y2="' + y(v) + '"/>' +
        '<text class="tick" x="' + (m.l - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + opt.yFmt(v) + "</text>");
    });
    var every = Math.max(1, Math.ceil(n / (iw / 62)));
    opt.runs.forEach(function (r, i) {
      if ((n - 1 - i) % every === 0) s.push('<text class="tick" x="' + x(i) + '" y="' + (H - 9) + '" text-anchor="middle">' + day(r.started) + "</text>");
    });
    if (opt.reference) {
      s.push('<line class="ref" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + y(opt.reference.value) + '" y2="' + y(opt.reference.value) + '"/>' +
        '<text class="tick" x="' + (m.l + 4) + '" y="' + (y(opt.reference.value) - 6) + '">' + esc(opt.reference.label) + "</text>");
    }
    if (opt.bars) {
      var bw = Math.min(24, Math.max(3, slot - 2));
      opt.runs.forEach(function (r, i) {
        var base = y(0);
        opt.series.forEach(function (q) {
          if (!q.values[i]) return;
          var h = Math.max(2, y(0) - y(q.values[i]));   // one failing check still shows
          s.push('<rect x="' + (x(i) - bw / 2) + '" y="' + (base - h) + '" width="' + bw + '" height="' + h + '" style="fill:' + q.color + '"/>');
          base -= h + 1;
        });
      });
      var lx = x(n - 1) + bw / 2 + 7, ly = y(opt.series[0].values[n - 1]) + 12;
      s.push('<text class="value" x="' + lx + '" y="' + ly + '">' + opt.endLabel + '</text><text class="tick" x="' + lx + '" y="' + (ly + 15) + '">passed</text>');
    } else {
      var ends = [];
      opt.series.forEach(function (q) {
        var d = "", pen = false, li = -1;
        q.values.forEach(function (v, i) {
          if (v == null) { pen = false; return; }
          d += (pen ? "L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1); pen = true; li = i;
        });
        s.push('<path class="line" stroke="' + q.color + '" d="' + d + '"/>');
        if (li >= 0) {
          s.push('<circle class="dot" cx="' + x(li) + '" cy="' + y(q.values[li]) + '" r="5" fill="' + q.color + '"/>');
          ends.push({ y: y(q.values[li]), x: x(li), t: opt.yFmt(q.values[li]) });
        }
      });
      ends.sort(function (a, b) { return a.y - b.y; });
      if (ends.length === 2 && ends[1].y - ends[0].y < 18) { var mid = (ends[0].y + ends[1].y) / 2; ends[0].y = mid - 9; ends[1].y = mid + 9; }
      ends.forEach(function (e) { s.push('<text class="value" x="' + (e.x + 11) + '" y="' + (e.y + 4) + '">' + e.t + "</text>"); });
    }
    s.push('<line class="cross" x1="0" x2="0" y1="' + m.t + '" y2="' + (m.t + ih) + '" visibility="hidden"/></svg><div class="bm-tip" hidden></div>');
    box.innerHTML = s.join("");

    var svg = box.firstChild, tip = box.lastChild, cross = svg.querySelector(".cross"), at = -1;
    function show(i) {
      at = Math.max(0, Math.min(n - 1, i));
      cross.setAttribute("x1", x(at)); cross.setAttribute("x2", x(at)); cross.setAttribute("visibility", "visible");
      tip.innerHTML = opt.tip(at); tip.hidden = false;
      var left = x(at) + 14;
      if (left + tip.offsetWidth > W - 4) left = x(at) - 14 - tip.offsetWidth;
      tip.style.left = Math.max(2, left) + "px"; tip.style.top = m.t + "px";
    }
    function hide() { at = -1; tip.hidden = true; cross.setAttribute("visibility", "hidden"); }
    box.onpointermove = function (e) { show(Math.floor((e.clientX - box.getBoundingClientRect().left - m.l) / slot)); };
    box.onpointerleave = hide; box.onblur = hide;
    box.onfocus = function () { if (box.matches(":focus-visible")) show(n - 1); };
    box.onkeydown = function (e) {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); show((at < 0 ? n - 1 : at) + (e.key === "ArrowLeft" ? -1 : 1)); }
      if (e.key === "Escape") hide();
    };
  }

  function tipHead(r) { return "<strong>" + day(r.started, { year: "numeric" }) + "</strong><span>" + esc(r.ref + "@" + r.sha) + "</span>"; }

  function drawCharts(runs) {
    var T = runs.map(function (r) { return tally(r.groups); });
    var ran = T.map(function (t) { return t.passed + t.known + t.failing; });
    chart({
      el: "bm-gate", label: "Checks passed, known differences and failing checks in each nightly run", runs: runs, bars: true,
      series: PARTS.map(function (p) { return { color: COLOR[p[0]], values: T.map(function (t) { return t[p[0]]; }) }; }),
      yTicks: ticks(Math.max.apply(null, ran), 4), yFmt: fmt, endLabel: share(T[T.length - 1].passed, ran[ran.length - 1]),
      tip: function (i) {
        return tipHead(runs[i]) + PARTS.map(function (p) {
          return '<span><i class="sq ' + p[0] + '"></i>' + fmt(T[i][p[0]]) + " " + p[1] + " (" + share(T[i][p[0]], ran[i]) + ")</span>";
        }).join("");
      }
    });
    var P = [["Linux-x64", "Linux", "#0071bf"], ["Windows-x64", "Windows", "#c77b16"]].map(function (p) {
      return { name: p[1], color: p[2], rows: runs.map(function (r) { return parity(r, p[0]); }) };
    });
    var all = [];
    P.forEach(function (p) { p.rows.forEach(function (r) { if (r) all.push(r.ratio); }); });
    var top = Math.max(1.6, Math.ceil(Math.max.apply(null, all) * 5) / 5), yt = [];
    for (var v = 0.8; v <= top + 0.001; v += 0.2) yt.push(+v.toFixed(1));
    if (Math.min.apply(null, all) < 0.8) { yt = ticks(top, 4); }
    chart({
      el: "bm-speed", label: "OpenSWMM 6.0 run time divided by SWMM 5.3.0 run time, each nightly", runs: runs,
      series: P.map(function (p) { return { color: p.color, values: p.rows.map(function (r) { return r ? r.ratio : null; }) }; }),
      yTicks: yt, yFmt: function (x) { return x.toFixed(x % 1 && Math.round(x * 100) % 10 ? 2 : 1) + "×"; },
      reference: { value: 1, label: "SWMM 5.3.0 = 1.0×" },
      tip: function (i) {
        return tipHead(runs[i]) + P.map(function (p) {
          var r = p.rows[i];
          return r ? '<span><i style="background:' + p.color + '"></i>' + p.name + " " + r.ratio.toFixed(2) + "× (" + duration(r.neu) + " vs " + duration(r.old) + ")</span>" : "";
        }).join("");
      }
    });
    var last = runs[runs.length - 1], L = parity(last, "Linux-x64"), Wn = parity(last, "Windows-x64");
    var rows = [["Linux", L], ["Windows", Wn]].filter(function (r) { return r[1]; });
    $("bm-times").innerHTML = rows.map(function (r) {
      return '<tr><th scope="row">' + r[0] + '</th><td class="num">' + fmt(r[1].runs) + '</td><td class="num">' + duration(r[1].old) + '</td><td class="num">' +
        duration(r[1].neu) + '</td><td class="num">' + r[1].ratio.toFixed(2) + "×</td></tr>";
    }).join("");
    $("bm-nights").innerHTML = runs.slice().reverse().map(function (r) {
      var t = tally(r.groups), a = parity(r, "Linux-x64"), b = parity(r, "Windows-x64");
      return '<tr><th scope="row"><a href="' + esc(r.url) + '">' + day(r.started, { year: "numeric" }) + "</a></th><td><code>" + esc(r.sha) + '</code></td><td class="num">' +
        fmt(t.total) + '</td><td class="num">' + fmt(t.passed) + '</td><td class="num">' + fmt(t.known) + '</td><td class="num">' + fmt(t.failing) + '</td><td class="num">' + fmt(t.notRun) + '</td><td class="num">' +
        (a ? a.ratio.toFixed(2) + "×" : "–") + '</td><td class="num">' + (b ? b.ratio.toFixed(2) + "×" : "–") + "</td></tr>";
    }).join("");
  }

  // ---------------------------------------------------------------- data
  var runs = [], live = false;
  function draw() {
    if (!runs.length) return;
    runs.sort(function (a, b) { return a.started < b.started ? -1 : 1; });
    drawLatest(runs, live); drawCharts(runs);
    document.documentElement.classList.add("bm-ready");
  }
  function json(u) { return fetch(u).then(function (r) { if (!r.ok) throw new Error(r.status + " " + u); return r.json(); }); }

  json("data/benchmark-runs.json").then(function (d) { runs = d.runs; draw(); }, function () {})
    .then(function () { return json(LIST); })
    .then(function (files) {
      var have = {};
      runs.forEach(function (r) { have[r.id] = true; });
      var missing = files.map(function (f) { return f.name; })
        .filter(function (f) { return /^\d+\.json$/.test(f) && !have[f.slice(0, -5)]; }).sort().slice(-MAX_FETCH);
      return Promise.all(missing.map(function (f) { return json(RAW + f).then(compact, function () { return null; }); }));
    })
    .then(function (more) { runs = runs.concat(more.filter(Boolean)); live = true; draw(); })
    .catch(function () {
      if (!runs.length) $("bm-state").innerHTML = "<div><strong>The nightly results could not be loaded.</strong><span>See the dashboard for the latest run.</span></div>";
    });

  var timer;
  window.addEventListener("resize", function () { clearTimeout(timer); timer = setTimeout(function () { if (runs.length) drawCharts(runs); }, 120); });
})();
