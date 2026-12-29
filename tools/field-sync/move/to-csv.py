# The raw results of the rehearsal as one table:
#   python3 tools/field-sync/move/to-csv.py <out.csv> <test> <label>=<folder in .tmp/move-results> …
# Of a list with more than 40 entries only the first ones are kept, with the number of the others.
import csv, json, sys

out, test, runs = sys.argv[1], sys.argv[2], sys.argv[3:]
rows, keys = [], ["run"]
for run in runs:
    label, folder = run.split("=")
    for line in open(f".tmp/move-results/{folder}/{test}.jsonl"):
        case = json.loads(line)
        keys += [key for key in case if key not in keys]
        rows.append({"run": label, **case})


def text(value):
    if isinstance(value, list):
        parts = [x if isinstance(x, str) else json.dumps(x, ensure_ascii=False) for x in value]
        more = [f"… and {len(parts) - 40} more"] if len(parts) > 40 else []
        return " | ".join(parts[:40] + more) or "none"
    return json.dumps(value, ensure_ascii=False) if isinstance(value, dict) else value


with open(out, "w", newline="") as file:
    table = csv.writer(file, lineterminator="\n")
    table.writerow(keys)
    table.writerows([text(row.get(key, "")) for key in keys] for row in rows)
