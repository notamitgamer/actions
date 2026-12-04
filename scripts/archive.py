"""Copy finished run logs from GitHub into a private Hugging Face bucket.

Runs inside GitHub Actions. The dashboard Worker hands out short-lived log URLs, so this job
needs no GitHub token for other repos. Env: DASHBOARD_URL, ARCHIVE_TOKEN, HF_TOKEN, HF_BUCKET.
"""
import gzip
import io
import json
import os
import re
import sys
import urllib.request
import zipfile

from huggingface_hub import HfApi

if not all(os.environ.get(k) for k in ("ARCHIVE_TOKEN", "HF_TOKEN", "HF_BUCKET")):
    print("Log archive is not set up (needs secrets ARCHIVE_TOKEN, HF_TOKEN and variable HF_BUCKET). Nothing to do.")
    sys.exit(0)

BASE = os.environ["DASHBOARD_URL"].rstrip("/")
AUTH = {"Authorization": f"Bearer {os.environ['ARCHIVE_TOKEN']}", "Content-Type": "application/json", "User-Agent": "archiver"}
MAX_BYTES = 40 * 1024 * 1024
BATCHES = 6  # 10 runs each

# Best-effort scrub of well-known secret shapes. GitHub already masks registered secrets.
SCRUB = re.compile(
    r"(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|hf_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|"
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|"
    r"(?i:authorization:\s*(?:bearer|token|basic)\s+)[^\s\"']+|xox[abprs]-[A-Za-z0-9-]{10,})"
)


def call(path, payload=None):
    req = urllib.request.Request(BASE + path, data=None if payload is None else json.dumps(payload).encode(), headers=AUTH)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            sys.exit(f"Dashboard said {e.code}: the ARCHIVE_TOKEN secret here must equal the ARCHIVE_TOKEN secret set on the Cloudflare Worker.")
        raise


def fetch_log(url):
    # The URL is a short-lived signed GitHub link; never send our own tokens to it.
    if not url.startswith("https://"):
        raise ValueError("unexpected log url")
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "archiver"}), timeout=120) as r:
        raw = r.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("log too large")
    out = []
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        for name in sorted(z.namelist()):
            out.append(f"===== {name} =====\n" + z.read(name).decode("utf-8", "replace"))
    return SCRUB.sub("[redacted]", "\n".join(out))


def main():
    bucket = os.environ["HF_BUCKET"]
    api = HfApi(token=os.environ["HF_TOKEN"])
    total = 0
    for _ in range(BATCHES):
        pending = call("/archive/pending")
        if not pending:
            break
        add, done = [], []
        for item in pending:
            if item["gone"] or not item["url"]:
                done.append({"id": item["id"], "attempt": item["attempt"], "path": None})  # expired: stop retrying
                continue
            try:
                add.append((gzip.compress(fetch_log(item["url"]).encode()), item["path"]))
                done.append({"id": item["id"], "attempt": item["attempt"], "path": item["path"]})
            except Exception as e:  # keep going; this run is retried on the next pass
                print(f"run {item['id']}: {e}", file=sys.stderr)
        if add:
            api.batch_bucket_files(bucket, add=add)
        if done:
            call("/archive/done", {"items": done})
        total += len(done)
        if not done:
            break
    print(f"archived {total} runs")


if __name__ == "__main__":
    main()
