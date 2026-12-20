#!/usr/bin/env python3
"""Refresh data/benchmark-runs.json, the copy of the nightly results benchmarks.html starts from.

benchmarks.html shows this copy at once, then asks GitHub for any newer nightly and adds it, so
the page stays current without this script. Run it now and then to keep that catch-up short:

    python3 data/benchmark_snapshot.py ../openswmm.engine.benchmarks

It reads runs/*.json from the benchmark-data branch of that checkout (fetched first).
"""
import json
import pathlib
import subprocess
import sys

KEEP = 60  # nightlies kept in the copy


def compact(run):
    """The fields the page uses. Keep in step with compact() in js/benchmarks.js."""
    groups = [{"suite": g["suite"], "platform": g["platform"], "cells": g["cells"],
               "verdicts": g["verdicts"], "gating": g["gating"],
               "engines": {k: {"runs": e["runs"], "passed": e["passed"], "wall_total": e["wall_total"],
                               "wall_median": e["wall_median"]} for k, e in g["engines"].items()}}
              for g in run["groups"]]
    return {"id": run["id"], "url": run["url"], "started": run["started"],
            "description": run.get("description", ""), "sha": run["engine"]["sha"],
            "sha_full": run["engine"].get("sha_full", ""), "ref": run["engine"]["ref"],
            "groups": groups}


def main():
    repo = sys.argv[1] if len(sys.argv) > 1 else "../openswmm.engine.benchmarks"
    git = lambda *a: subprocess.run(["git", "-C", repo, *a], check=True, capture_output=True, text=True).stdout
    git("fetch", "-q", "origin", "benchmark-data")
    names = git("ls-tree", "--name-only", "origin/benchmark-data", "runs/").split()
    runs = [compact(json.loads(git("show", f"origin/benchmark-data:{n}"))) for n in names]
    runs.sort(key=lambda r: r["started"])
    out = pathlib.Path(__file__).with_name("benchmark-runs.json")
    out.write_text(json.dumps({"runs": runs[-KEEP:]}, separators=(",", ":")) + "\n")
    print(f"{out}: {len(runs[-KEEP:])} runs, latest {runs[-1]['started']}")


if __name__ == "__main__":
    main()
