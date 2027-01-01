"""Daily updater: fetch every NAV published since the last stored date, append, recompute.

Run:  python scripts/update.py
Safe to run any number of times. It re-reads the last few days (late NAVs, revisions) and
catches up any number of missed days in one go.

Sources (both official AMFI):
  * NAV history report: every scheme, any date range; carries the full scheme name, so it is
    the only source used to decide what is Regular + Growth. Lags about a day.
  * NAVAll.txt: the newest day. Used only for NAVs of schemes already classified.
  * mfapi.in: per-scheme fallback if the history report is down and days were missed.
"""
from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone

import pandas as pd

import navlib as L

IST = timezone(timedelta(hours=5, minutes=30))
OVERLAP_DAYS = 5


def main() -> int:
    today = datetime.now(IST).date()
    schemes = L.load_schemes()
    store = L.load_store([today.year - 1, today.year])
    last = max(store["date"]) if len(store) else today - timedelta(days=30)
    start = last - timedelta(days=OVERLAP_DAYS)
    L.log(f"last stored NAV date {last}; fetching {start} → {today}")

    hist = latest = None
    try:
        hist = L.fetch_history(start, today)
    except Exception as e:
        L.log(f"AMFI history report failed: {e}")
    try:
        latest = L.fetch_latest()
    except Exception as e:
        L.log(f"AMFI NAVAll.txt failed: {e}")
    parts, sources = [], []
    if hist is None and latest is None:
        L.log("both AMFI sources failed; fetching every scheme from mfapi.in instead")
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=8) as ex:
            def one(c):
                try:
                    return L.fetch_mfapi(int(c), since=start)
                except Exception:
                    return None
            got = [g for g in ex.map(one, sorted(schemes["code"])) if g is not None and len(g)]
        if not got:
            L.log("mfapi.in failed too; will try again next run")
            return 1
        mf = pd.concat(got, ignore_index=True)
        parts.append(mf)
        sources.append("mfapi")
        seen = mf.groupby("code")["date"].max().astype(str)
        schemes["last_seen"] = [max(str(ls), seen.get(c, "")) for c, ls in zip(schemes["code"], schemes["last_seen"])]

    unclassified = []
    if hist is not None:
        # Since Dec 2026 AMFI gives short scheme names and, for some fund houses, blank Plan/Option.
        # Known schemes keep the classification and full name they already have. A new code is
        # added only when AMFI labels it Regular + Growth; unlabelled new codes are listed, not guessed.
        known0 = set(schemes["code"])
        fresh = hist[~hist["code"].isin(known0)]
        labelled = (fresh["plan"].str.strip() != "") | (fresh["option"].str.strip() != "")
        strict = (fresh["plan"].str.lower().str.contains("regular")
                  & fresh["option"].str.strip().str.lower().str.fullmatch(r"growth(?: option| plan)?"))
        rg_new = fresh[labelled & strict & L.is_regular_growth(fresh)]
        unclassified = sorted(set(fresh.loc[~labelled & fresh["section"].str.lower().str.startswith("open"), "code"]))
        if len(rg_new):
            schemes = L.merge_schemes(schemes, rg_new)
            # A code new to the list may be an old fund (e.g. relabelled by AMFI): pull its full
            # history so returns, launch date and since-inception are right from day one.
            for c in sorted(set(rg_new["code"])):
                try:
                    parts.append(L.fetch_mfapi(int(c)))
                except Exception as e:
                    L.log(f"  history for new scheme {c} not fetched: {e}")
        seen = hist[hist["code"].isin(known0)].groupby("code")["date"].max().astype(str)
        schemes["last_seen"] = [max(str(ls), seen.get(c, "")) for c, ls in zip(schemes["code"], schemes["last_seen"])]
        parts.append(hist[hist["code"].isin(set(schemes["code"]))][["code", "date", "nav"]])
        sources.append("amfi-history")
        if unclassified:
            L.log(f"{len(unclassified)} new code(s) without plan/option labels skipped (can't tell Direct/Regular)")
    known = set(schemes["code"])
    if latest is not None:
        lat = latest[latest["code"].isin(known) & (latest["date"] >= today - timedelta(days=10))]
        parts.append(lat[["code", "date", "nav"]])
        sources.append("amfi-latest")
        seen = lat.groupby("code")["date"].max().astype(str)
        schemes["last_seen"] = [max(str(ls), seen.get(c, "")) for c, ls in zip(schemes["code"], schemes["last_seen"])]

        # History report down and more than one day missed → backfill per scheme from mfapi.in
        if hist is None and len(lat):
            missed = pd.bdate_range(last + timedelta(days=1), max(lat["date"]) - timedelta(days=1))
            if len(missed):
                L.log(f"{len(missed)} business day(s) missing; backfilling from mfapi.in")
                for c in sorted(known):
                    try:
                        parts.append(L.fetch_mfapi(int(c), since=last))
                    except Exception as e:
                        L.log(f"  mfapi {c}: {e}")
                sources.append("mfapi")
    new = pd.concat(parts, ignore_index=True)
    source = "+".join(sources)

    # Drop schemes that stopped publishing (closed / merged)
    newest = max(pd.to_datetime(schemes["last_seen"])).date()
    stale_cut = newest - timedelta(days=L.STALE_DAYS)
    dropped = schemes[pd.to_datetime(schemes["last_seen"]).dt.date < stale_cut]
    schemes = schemes[~schemes["code"].isin(dropped["code"])]
    if len(dropped):
        L.log(f"dropping {len(dropped)} scheme(s) with no NAV for {L.STALE_DAYS}+ days: "
              + ", ".join(dropped["name"].head(5)) + ("…" if len(dropped) > 5 else ""))

    problems = L.check_schemes(L.load_schemes(), schemes)
    if problems:
        L.log("STOPPED — nothing written or published, yesterday's data stays live:")
        for p in problems:
            L.log(f"  ✗ {p}")
        print(f"::error::NAV update stopped: {' | '.join(problems)}", flush=True)
        return 2

    keep = set(schemes["code"])
    new = new[new["code"].isin(keep)]
    touched = {d.strftime("%Y-%m") for d in new["date"]}
    if len(dropped):  # prune their rows from every month file
        full = L.load_store()
        full = full[full["code"].isin(keep)]
        L.write_months(pd.concat([full, new], ignore_index=True))
    else:
        base = L.load_store(sorted({int(m[:4]) for m in touched}))
        L.write_months(pd.concat([base, new], ignore_index=True), touched)

    schemes.to_csv(L.SCHEMES_CSV, index=False)

    # Benchmark trackers (ETFs etc.): same AMFI pull, codes from data/benchmark_map.json
    import seed_proxies
    seed_proxies.main()
    pc = L.proxy_codes()
    if pc:
        src = [x for x in (hist, latest) if x is not None]
        px = pd.concat(src, ignore_index=True) if src else None
        if px is not None and len(px):
            px = px[px["code"].isin(pc)][["code", "date", "nav"]]
            pm = {d.strftime("%Y-%m") for d in px["date"]}
            if pm:
                base_px = L.load_store(sorted({int(m[:4]) for m in pm}), root=L.PROXY_DIR)
                L.write_months(pd.concat([base_px, px], ignore_index=True), pm, root=L.PROXY_DIR)
                L.log(f"trackers: {px['code'].nunique()} of {len(pc)} updated")

    after = L.load_store([today.year])
    latest_d = max(after["date"]) if len(after) else last
    L.save_state(updated_at=datetime.now(IST).isoformat(timespec="seconds"),
                 latest_nav_date=str(latest_d), source=source,
                 schemes=len(schemes), rows_fetched=int(len(new)),
                 unclassified_new_codes=len(unclassified))
    L.log(f"done: latest NAV date {latest_d}, {len(schemes)} schemes, {len(new)} rows via {source}")

    import compute
    compute.main()
    return 0


if __name__ == "__main__":
    sys.exit(main())
