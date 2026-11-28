"""Build a review report from cached ChEBI flat files, without writing production data."""
import argparse
from collections import defaultdict
import csv
import gzip
import json
from pathlib import Path
import re
import unicodedata


def normalize(name):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", name).replace("′", "'").strip().casefold())


def read_table(cache, name):
    with gzip.open(cache / f"chebi-{name}.tsv.gz", "rt", encoding="utf-8", newline="") as stream:
        yield from csv.DictReader(stream, delimiter="\t")


def reviewed(row):
    return row["status_id"] in {"1", "3"}


def valid_cas(value):
    if not re.fullmatch(r"[1-9]\d{1,6}-\d\d-\d", value):
        return False
    digits = value.replace("-", "")
    return sum(i * int(d) for i, d in enumerate(reversed(digits[:-1]), 1)) % 10 == int(digits[-1])


def selection(path):
    category = None
    for line in path.read_text(encoding="utf-8").splitlines():
        field = line.strip()
        if not field or field.startswith("#"):
            continue
        if field.startswith("@"):
            category = field[1:]
            continue
        query, zh, *aliases = (part.strip() for part in field.split("|"))
        if not category or not query or not zh:
            raise ValueError(f"Incomplete selection: {line}")
        yield {"category": category, "query": query, "nameZh": zh, "aliases": aliases}


def build_review(cache, items, required_keys=()):
    wanted = {normalize(item["query"]) for item in items}
    compounds, matches = {}, defaultdict(set)
    for row in read_table(cache, "compounds"):
        if reviewed(row) and row["stars"] in {"2", "3"} and not row["parent_id"]:
            compounds[row["id"]] = row
            key = normalize(row["name"])
            if key in wanted:
                matches[key].add(row["id"])
    for row in read_table(cache, "names"):
        if not reviewed(row) or row["compound_id"] not in compounds or row["type"] not in {"SYNONYM", "IUPAC_NAME"}:
            continue
        key = normalize(row["name"])
        if key in wanted:
            matches[key].add(row["compound_id"])
    ids = {cid for group in matches.values() for cid in group}
    keys = set(required_keys)
    structures = {}
    for row in read_table(cache, "structures"):
        cid = row["compound_id"]
        if ((cid in ids or row["standard_inchi_key"] in keys) and cid in compounds
                and reviewed(row) and row["default_structure"].lower() in {"true", "1", "t"}
                and row["standard_inchi_key"] and row["smiles"]):
            structures[cid] = row
    sources = {row["id"]: row["name"] for row in read_table(cache, "source")}
    cas = defaultdict(set)
    for row in read_table(cache, "database_accession"):
        if row["compound_id"] in structures and row["type"] == "CAS" and reviewed(row) and valid_cas(row["accession_number"]):
            cas[row["compound_id"]].add((row["accession_number"], sources[row["source_id"]]))
    candidates, by_key = {}, defaultdict(list)
    for row in read_table(cache, "chemical_data"):
        cid = row["compound_id"]
        if cid not in structures or not reviewed(row) or row["charge"] != "0" or not row["mass"] or not row["formula"]:
            continue
        s = structures[cid]
        if row["structure_id"] != s["id"]:
            continue
        compound = {
            "accession": compounds[cid]["chebi_accession"],
            "name": compounds[cid]["name"], "stars": int(compounds[cid]["stars"]),
            "formula": row["formula"], "mass": float(row["mass"]), "smiles": s["smiles"],
            "inchiKey": s["standard_inchi_key"], "inchi": s["standard_inchi"],
            "casCandidates": sorted(cas[cid]),
        }
        candidates[cid] = compound
        if compound["inchiKey"] in keys:
            by_key[compound["inchiKey"]].append(compound)
    return {
        "candidates": [{**item, "matches": [candidates[cid] for cid in sorted(matches[normalize(item["query"])])
                                          if cid in candidates]} for item in items],
        "existingKeys": dict(by_key),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("selection", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--cache", type=Path, default=Path("local-data/compound-cache"))
    parser.add_argument("--seed-data", type=Path, default=Path("data/compounds"))
    args = parser.parse_args()
    seeds = {row["inchiKey"] for path in args.seed_data.glob("*.json")
             for row in json.loads(path.read_text(encoding="utf-8")) if row["inchiKey"]}
    items = list(selection(args.selection))
    output = build_review(args.cache, items, seeds)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(output, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    print(f"Prepared {len(items)} candidate names and {len(output['existingKeys'])} existing identity comparisons.")


if __name__ == "__main__":
    main()
