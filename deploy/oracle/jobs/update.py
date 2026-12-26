#!/usr/bin/env python3
"""Pulls the newest checked website package and switches to it atomically. The old version stays until the new one is complete."""
import hashlib, json, os, re, shutil, sys, tarfile, urllib.request

ROOT = sys.argv[1] if len(sys.argv) > 1 else "/srv/seasonality/www"
BASE = sys.argv[2] if len(sys.argv) > 2 else "https://github.com/ondrejmatousek/SeasonalityApp/releases/download/hosted-site/"
KEEP = 3


def fetch(name, target):
    request = urllib.request.Request(BASE + name, headers={"User-Agent": "seasonality-updater", "Cache-Control": "no-cache"})
    with urllib.request.urlopen(request, timeout=60) as response, open(target, "wb") as file:
        shutil.copyfileobj(response, file)


def sha256(path):
    with open(path, "rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def main():
    releases, work = os.path.join(ROOT, "releases"), os.path.join(ROOT, "work")
    shutil.rmtree(work, ignore_errors=True)
    os.makedirs(releases, exist_ok=True)
    os.makedirs(work)
    fetch("latest.json", os.path.join(work, "latest.json"))
    with open(os.path.join(work, "latest.json"), encoding="utf-8") as file:
        pointer = json.load(file)
    asset = pointer["asset"]
    if not re.fullmatch(r"site-\d{14}-[a-f0-9]{12}\.tar\.gz", asset):
        raise SystemExit("Invalid package name")
    name, current = asset[: -len(".tar.gz")], os.path.join(ROOT, "current")
    active = os.path.basename(os.readlink(current)) if os.path.islink(current) else ""
    if name <= active:  # Names start with a UTC time; an older package never replaces a newer one.
        print("up to date", active)
        return
    if shutil.disk_usage(ROOT).free < 5 * 1024**3:
        raise SystemExit("Less than 5 GB free, keeping the current version")
    package = os.path.join(work, asset)
    fetch(asset, package)
    if sha256(package) != pointer["sha256"]:
        raise SystemExit("Checksum mismatch, keeping the current version")
    with tarfile.open(package) as archive:
        archive.extractall(work, filter="data")
    site = os.path.join(work, "public-site")
    if sha256(os.path.join(site, "data", "manifest.json")) != pointer["manifestSha256"] or not os.path.isfile(os.path.join(site, "index.html")):
        raise SystemExit("Incomplete package, keeping the current version")
    target = os.path.join(releases, name)
    shutil.rmtree(target, ignore_errors=True)
    os.rename(site, target)
    link = os.path.join(ROOT, "current.new")
    if os.path.lexists(link):
        os.remove(link)
    os.symlink(os.path.join("releases", name), link)
    os.replace(link, current)
    shutil.rmtree(work)
    for old in sorted(os.listdir(releases))[:-KEEP]:
        shutil.rmtree(os.path.join(releases, old))
    print("activated", name)


main()
