(function () {
  "use strict";

  const SOURCE_URL = "https://goldenshq.github.io/apps.json";

  function fallbackCopy(text) {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch (_err) {
      copied = false;
    }
    document.body.removeChild(area);
    return copied;
  }

  function setupCopyButton() {
    const btn = document.getElementById("copy-source-btn");
    if (!btn) return;
    const defaultLabel = btn.textContent;
    let resetTimer = null;

    btn.addEventListener("click", async () => {
      let ok = false;
      if (navigator.clipboard && window.isSecureContext) {
        try {
          await navigator.clipboard.writeText(SOURCE_URL);
          ok = true;
        } catch (_err) {
          ok = fallbackCopy(SOURCE_URL);
        }
      } else {
        ok = fallbackCopy(SOURCE_URL);
      }

      btn.textContent = ok ? "Copied" : "Copy failed";
      if (resetTimer) clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        btn.textContent = defaultLabel;
      }, 2000);
    });
  }

  function formatBytes(bytes) {
    const num = Number(bytes);
    if (!Number.isFinite(num) || num <= 0) return "";
    return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function hydrateSourceApps() {
    let data;
    try {
      const response = await fetch("./apps.json", { cache: "no-store" });
      if (!response.ok) return;
      data = await response.json();
    } catch (_err) {
      return;
    }

    if (!data || !Array.isArray(data.apps)) return;

    for (const app of data.apps) {
      if (!app || !app.bundleIdentifier || !Array.isArray(app.versions)) continue;
      const latest = app.versions[0];
      if (!latest) continue;

      const metaParts = [];
      if (latest.minOSVersion) metaParts.push(`iOS ${latest.minOSVersion}+`);
      const sizeText = formatBytes(latest.size);
      if (sizeText) metaParts.push(sizeText);
      if (latest.date) metaParts.push(latest.date);

      const metaText = metaParts.join(" · ");

      document
        .querySelectorAll(`[data-app-meta="${CSS.escape(app.bundleIdentifier)}"]`)
        .forEach((el) => {
          el.textContent = metaText;
        });

      if (latest.downloadURL) {
        document
          .querySelectorAll(`[data-app-download="${CSS.escape(app.bundleIdentifier)}"]`)
          .forEach((el) => {
            el.setAttribute("href", latest.downloadURL);
            el.hidden = false;
          });
      }
    }
  }

  setupCopyButton();
  hydrateSourceApps();
})();
