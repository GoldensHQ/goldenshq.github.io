#!/usr/bin/env node
/**
 * Keeps this AltStore source in sync with each app's latest GitHub release.
 *
 * For every app below it picks the newest release (pre-releases included) that
 * ships the configured .ipa, reads version / build / minOSVersion from the
 * IPA's Info.plist, and prepends that version to apps.json and altstore.json.
 * Apps with a `mirror` are copied into this repo (their IPA's bundle IDs are
 * rewritten to the source's bundleIdentifier) and served from GitHub Pages.
 * It also refreshes the version labels on index.html.
 *
 * Usage: node scripts/update-source.mjs
 * GITHUB_TOKEN is optional locally (raises the API rate limit) and set by the
 * scheduled GitHub Actions workflow.
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const USER_AGENT = "goldenshq-altsource-updater";
const TOKEN = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "";
const RAW_BASE = "https://raw.githubusercontent.com/GoldensHQ/goldenshq.github.io/main";

/**
 * Apps to track.
 * - `asset` is an exact release file name; `assetPattern` is the fallback.
 * - `mirror` copies the build into this repo instead of linking the release,
 *   rewriting the IPA's bundle IDs to `bundleIdentifier`.
 */
const APPS = [
  {
    bundleIdentifier: "com.goldenshq.henge",
    repo: "GoldensHQ/HengeRemastered",
    asset: "Henge.ipa",
  },
  {
    bundleIdentifier: "com.goldenshq.goldennuggetmobile",
    repo: "GoldensHQ/GoldenNugget-mobile",
    assetPattern: /^GoldenNuggetMobile\.ipa$/i,
  },
  {
    bundleIdentifier: "com.awesomenull.worstgestalt",
    repo: "GoldensHQ/worstgestalt",
    assetPattern: /^worsegestalt\.ipa$/i,
  },
];

const SOURCE_FILES = ["apps.json", "altstore.json"];

// Reads the Info.plist out of an .ipa zip and, for mirrored builds, rewrites the
// bundle identifier (and its .JITHelper / .StikJIT children) before saving.
const PY_HELPER = `
import json, plistlib, sys, zipfile

KEYS = ["CFBundleIdentifier", "CFBundleShortVersionString", "CFBundleVersion", "MinimumOSVersion"]

def app_plist(archive):
    names = [n for n in archive.namelist()
             if n.startswith("Payload/") and n.endswith(".app/Info.plist") and n.count("/") == 2]
    if not names:
        raise SystemExit("no Payload/*.app/Info.plist inside the IPA")
    return sorted(names)[0]

def read(path):
    with zipfile.ZipFile(path) as archive:
        with archive.open(app_plist(archive)) as handle:
            info = plistlib.load(handle)
    return {key: info[key] for key in KEYS if info.get(key) is not None}

def patchable(name):
    if not name.startswith("Payload/") or not name.endswith("/Info.plist"):
        return False
    return any(part.endswith((".app", ".appex", ".framework")) for part in name.split("/")[:-1])

def rebrand(source, target, new_root):
    root_id = read(source)["CFBundleIdentifier"]
    with zipfile.ZipFile(source) as zin, zipfile.ZipFile(target, "w") as zout:
        for entry in zin.infolist():
            data = zin.read(entry.filename)
            if patchable(entry.filename):
                info = plistlib.loads(data)
                old = info.get("CFBundleIdentifier", "")
                if old == root_id or old.startswith(root_id + "."):
                    info["CFBundleIdentifier"] = new_root + old[len(root_id):]
                    fmt = plistlib.FMT_BINARY if data[:8] == b"bplist00" else plistlib.FMT_XML
                    data = plistlib.dumps(info, fmt=fmt)
            zout.writestr(entry, data)
    return read(target)

if sys.argv[1] == "read":
    print(json.dumps(read(sys.argv[2])))
else:
    print(json.dumps(rebrand(sys.argv[2], sys.argv[3], sys.argv[4])))
`;

async function githubJson(url) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": USER_AGENT,
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    },
  });
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText} from ${url}`);
  }
  return response.json();
}

function ipaAsset(release, app) {
  const assets = (release.assets ?? []).filter((asset) => asset.state === "uploaded");
  if (app.asset) {
    return assets.find((asset) => asset.name === app.asset);
  }
  const pattern = app.assetPattern ?? /\.ipa$/i;
  return assets.find((asset) => pattern.test(asset.name) && !/\.tipa$/i.test(asset.name));
}

function releaseTime(release) {
  return Date.parse(release.published_at ?? release.created_at ?? 0) || 0;
}

async function latestReleaseWithIpa(app) {
  const releases = await githubJson(`https://api.github.com/repos/${app.repo}/releases?per_page=30`);
  const candidates = releases.filter((release) => !release.draft).sort((a, b) => releaseTime(b) - releaseTime(a));
  for (const release of candidates) {
    const asset = ipaAsset(release, app);
    if (asset) {
      return { release, asset };
    }
  }
  throw new Error("no release ships a matching .ipa");
}

async function downloadIpa(asset, destination) {
  // The CDN redirect does not accept the API token, so keep this request anonymous.
  const response = await fetch(asset.browser_download_url, {
    headers: { "User-Agent": USER_AGENT },
  });
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText} downloading ${asset.browser_download_url}`);
  }
  writeFileSync(destination, Buffer.from(await response.arrayBuffer()));
}

function python(args) {
  try {
    const output = execFileSync("python3", ["-c", PY_HELPER, ...args], {
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    });
    return JSON.parse(output);
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error("python3 is required to read the Info.plist inside the IPA");
    }
    throw new Error(`could not read the IPA's Info.plist: ${String(error.stderr ?? error.message).trim()}`);
  }
}

function stripMarkup(line) {
  return line
    .replace(/<[^>]+>/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/^#{1,6}\s*/, "")
    .replace(/^[-*+>]\s*/, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** One line of "what's new": the release heading plus its first list item. */
function summarize(body, fallback) {
  const lines = String(body ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({ bullet: /^[-*+]\s/.test(line), text: stripMarkup(line) }))
    .filter((line) => line.text);
  if (lines.length === 0) {
    return fallback;
  }
  const title = lines[0].text;
  const bullet = lines.slice(1, 12).find((line) => line.bullet)?.text;
  const text = bullet ? `${title} — ${bullet}` : title;
  return text.length > 250 ? `${text.slice(0, 247).trimEnd()}…` : text;
}

function versionLabel(version, tag) {
  const prerelease = /^\d[^-]*-(.+)$/.exec(tag ?? "")?.[1];
  if (!prerelease) {
    return version;
  }
  return `${version} (${prerelease.replace(/[._-]+/g, " ").trim()})`;
}

function versionEntry(info, release, downloadURL, size, previous) {
  const entry = {
    version: info.CFBundleShortVersionString,
    buildVersion: String(info.CFBundleVersion ?? ""),
    date: (release.published_at ?? release.created_at ?? new Date().toISOString()).slice(0, 10),
    localizedDescription: summarize(release.body, previous?.localizedDescription),
    downloadURL,
    size,
  };
  if (info.MinimumOSVersion) {
    entry.minOSVersion = info.MinimumOSVersion;
  }
  return entry;
}

function newestEntries() {
  const source = JSON.parse(readFileSync(join(ROOT, "apps.json"), "utf8"));
  return new Map(
    (source.apps ?? []).map((app) => [app.bundleIdentifier, app.versions?.[0]]),
  );
}

async function resolveUpdate(app, tempDir, newest) {
  const { release, asset } = await latestReleaseWithIpa(app);
  const downloaded = join(tempDir, `${app.bundleIdentifier}.ipa`);
  await downloadIpa(asset, downloaded);

  let info = python(["read", downloaded]);
  const sameRelease =
    newest &&
    newest.version === info.CFBundleShortVersionString &&
    String(newest.buildVersion) === info.CFBundleVersion;

  if (app.mirror) {
    const mirrorPath = join(ROOT, app.mirror);
    const downloadURL = `${RAW_BASE}/${app.mirror}`;
    const date = (release.published_at ?? release.created_at ?? "").slice(0, 10);

    if (sameRelease && existsSync(mirrorPath)) {
      return { entry: null, version: info.CFBundleShortVersionString, tag: release.tag_name, downloadURL, mirrored: true };
    }
    if (newest?.date && date && date < newest.date) {
      return { entry: null, version: info.CFBundleShortVersionString, tag: release.tag_name, downloadURL, stale: true };
    }

    if (info.CFBundleIdentifier !== app.bundleIdentifier || !existsSync(mirrorPath)) {
      const patched = join(tempDir, `${app.bundleIdentifier}-patched.ipa`);
      info = python(["rebrand", downloaded, patched, app.bundleIdentifier]);
      if (info.CFBundleIdentifier !== app.bundleIdentifier) {
        throw new Error(`IPA is ${info.CFBundleIdentifier}, expected ${app.bundleIdentifier}`);
      }
      copyFileSync(patched, mirrorPath);
    } else {
      copyFileSync(downloaded, mirrorPath);
    }

    return {
      entry: versionEntry(info, release, downloadURL, statSync(mirrorPath).size, newest),
      version: info.CFBundleShortVersionString,
      tag: release.tag_name,
      downloadURL,
      mirrored: true,
    };
  }

  if (info.CFBundleIdentifier !== app.bundleIdentifier) {
    throw new Error(`IPA is ${info.CFBundleIdentifier}, expected ${app.bundleIdentifier}`);
  }

  if (sameRelease) {
    return {
      entry: null,
      version: info.CFBundleShortVersionString,
      tag: release.tag_name,
      downloadURL: asset.browser_download_url,
      size: asset.size,
    };
  }

  return {
    entry: versionEntry(info, release, asset.browser_download_url, asset.size, newest),
    version: info.CFBundleShortVersionString,
    tag: release.tag_name,
    downloadURL: asset.browser_download_url,
  };
}

function syncSource(filePath, updates) {
  const original = readFileSync(filePath, "utf8");
  const source = JSON.parse(original);
  const changes = [];

  for (const app of source.apps ?? []) {
    const update = updates.get(app.bundleIdentifier);
    if (!update) {
      continue;
    }
    app.versions ??= [];
    const newest = app.versions[0];

    if (!update.entry) {
      // Already listed, but follow the release asset if the download moved.
      const sizeMoved = Number.isFinite(update.size) && newest && newest.size !== update.size;
      const urlMoved = newest && newest.downloadURL !== update.downloadURL;
      if (!update.mirrored && newest && (urlMoved || sizeMoved)) {
        newest.downloadURL = update.downloadURL;
        if (sizeMoved) {
          newest.size = update.size;
        }
        changes.push(`${app.name}: ${newest.version} now downloads from its GitHub release`);
      }
      continue;
    }

    if (!newest || newest.version !== update.entry.version ||
        String(newest.buildVersion) !== update.entry.buildVersion) {
      app.versions.unshift(update.entry);
      changes.push(
        `${app.name}: ${newest ? `${newest.version} → ` : ""}${update.entry.version} (build ${update.entry.buildVersion})`,
      );
    }
  }

  const next = `${JSON.stringify(source, null, 2)}\n`;
  if (next !== original) {
    writeFileSync(filePath, next);
  }
  return changes;
}

function syncIndexLabels(labels, downloads) {
  const filePath = join(ROOT, "index.html");
  const original = readFileSync(filePath, "utf8");
  const next = original
    .replace(
      /(<span data-app-version="([^"]+)">)[\s\S]*?(<\/span>)/g,
      (match, open, bundleIdentifier, close) =>
        labels.has(bundleIdentifier) ? `${open}${labels.get(bundleIdentifier)}${close}` : match,
    )
    .replace(
      /(<a\b[^>]*data-app-download="([^"]+)"[^>]*href=")[^"]*(")/g,
      (match, open, bundleIdentifier, close) =>
        downloads.has(bundleIdentifier) ? `${open}${downloads.get(bundleIdentifier)}${close}` : match,
    );
  if (next !== original) {
    writeFileSync(filePath, next);
  }
}

async function main() {
  const tempDir = mkdtempSync(join(tmpdir(), "altsource-"));
  const newest = newestEntries();
  const updates = new Map();
  const labels = new Map();
  const downloads = new Map();
  const failures = [];

  try {
    for (const app of APPS) {
      try {
        const update = await resolveUpdate(app, tempDir, newest.get(app.bundleIdentifier));
        if (update.version && update.tag) {
          labels.set(app.bundleIdentifier, versionLabel(update.version, update.tag));
        }
        if (update.downloadURL) {
          downloads.set(app.bundleIdentifier, update.downloadURL);
        }
        if (update.stale) {
          console.warn(`! ${app.repo}: release ${update.version} is older than the listed entry; skipped`);
        }
        updates.set(app.bundleIdentifier, update);
      } catch (error) {
        failures.push(app.repo);
        console.warn(`! ${app.repo}: ${error.message}`);
      }
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  if (updates.size === 0) {
    console.error("No app could be checked; the source was left unchanged.");
    return 1;
  }

  const changes = new Set();
  for (const file of SOURCE_FILES) {
    for (const change of syncSource(join(ROOT, file), updates)) {
      changes.add(change);
    }
  }
  syncIndexLabels(labels, downloads);

  if (changes.size === 0) {
    console.log("Source already up to date.");
  } else {
    for (const change of changes) {
      console.log(`✓ ${change}`);
    }
  }

  return failures.length === APPS.length ? 1 : 0;
}

process.exitCode = await main();
