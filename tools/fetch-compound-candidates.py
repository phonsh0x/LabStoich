"""Fetch PubChem-generated candidate properties. The cache is never shipped."""
import argparse
import json
import subprocess
from tempfile import NamedTemporaryFile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIELDS = "Title,MolecularFormula,MolecularWeight,SMILES,InChIKey"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("cid", nargs="+", type=int)
parser.add_argument("--normalized-out", type=Path, help="write a new candidate JSON file for human review")
args = parser.parse_args()
cache = ROOT / "local-data" / "compound-cache" / "pug-properties"
cache.mkdir(parents=True, exist_ok=True)
unique = list(dict.fromkeys(args.cid))
pending = []
for cid in unique:
    if cid < 1:
        parser.error("CID must be positive")
    if not (cache / f"{cid}.json").is_file():
        pending.append(cid)
for begin in range(0, len(pending), 30):
    batch = pending[begin:begin + 30]
    segment = ",".join(map(str, batch))
    url = f"https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/{segment}/property/{FIELDS}/JSON"
    response = subprocess.check_output(["curl", "-q", "-fsSL", "--retry", "3", "--retry-delay", "2",
                                        "--connect-timeout", "10", "--max-time", "60", url])
    rows = json.loads(response)["PropertyTable"]["Properties"]
    if {row["CID"] for row in rows} != set(batch):
        raise RuntimeError("Unexpected or incomplete CID response")
    for row in rows:
        with NamedTemporaryFile("w", dir=cache, encoding="utf-8", delete=False) as temp:
            json.dump(row, temp, indent=2)
            temp.write("\n")
        Path(temp.name).replace(cache / f"{row['CID']}.json")
    time.sleep(1)
if args.normalized_out:
    candidates = []
    for cid in unique:
        source = json.loads((cache / f"{cid}.json").read_text(encoding="utf-8"))
        candidates.append({
            "titleForReview": source["Title"], "pubChemCid": cid,
            "id": f"pubchem:{cid}", "formula": source["MolecularFormula"].strip(),
            "mw": float(source["MolecularWeight"]),
            "smiles": source["SMILES"], "inchiKey": source["InChIKey"],
            "sourceForReview": f"https://pubchem.ncbi.nlm.nih.gov/compound/{cid}",
        })
    with args.normalized_out.open("x", encoding="utf-8") as stream:
        json.dump(candidates, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
print(f"Cached {len(pending)} new properties; identity and license review still required.")
