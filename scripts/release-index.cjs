// The Actions token can also see unpublished drafts. Copy only public fields.
const fs = require("node:fs");
const releases = JSON.parse(fs.readFileSync(0, "utf8"))
  .filter(r => r.draft === false && r.published_at && /^v\d+\.\d+\.\d+(-rc\.\d+)?$/.test(r.tag_name))
  .map(({ tag_name, published_at, prerelease, body, assets }) => ({
    tag_name, published_at, prerelease, draft: false, body: (body || "").slice(0, 64000),
    assets: assets.filter(a => a.state === "uploaded" && a.size > 0 && /^sha256:[a-f0-9]{64}$/.test(a.digest))
      .map(({ name, state, size, digest, browser_download_url }) => ({ name, state, size, digest, browser_download_url })),
  }));
const index = JSON.stringify(releases);
if (!releases.length || Buffer.byteLength(index) > 8 * 1024 * 1024) throw new Error("Invalid public release index");
process.stdout.write(index);
