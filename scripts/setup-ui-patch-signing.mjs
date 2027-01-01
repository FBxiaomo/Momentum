// 一次性初始化。私钥只在内存和 gh 的标准输入中出现，不写入文件或命令行。
import { generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = "FBxiaomo/Momentum";
const environment = "ui-patch-signing";
const prefix = "repos/" + repo;
const target = prefix + "/environments/" + environment;
const variable = "UI_PATCH_PUBLIC_KEY";
const secret = "UI_PATCH_PRIVATE_KEY";

function gh(args, input) {
  const env = { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" };
  delete env.GH_DEBUG;
  const result = spawnSync("gh", args, { env, input, windowsHide: true, encoding: "utf8", timeout: 30000 });
  if (result.error || result.status !== 0) {
    throw Error(args[0] === "secret" ? "Unable to store UI signing secret" : result.stderr || "GitHub CLI failed");
  }
  return result.stdout;
}

export function setup(run = gh) {
  const get = url => JSON.parse(run(["api", url]));
  const write = (method, url, body) => run(["api", "--method", method, url, "--input", "-"], JSON.stringify(body));
  const repository = get(prefix);
  if (repository.full_name !== repo || !repository.permissions?.admin || repository.default_branch !== "main") {
    throw Error("Check repository, admin permissions and default branch");
  }
  const hasName = (endpoint, collection, name) => run(["api", "--paginate", endpoint,
    "--jq", "." + collection + "[].name"]).trim().split(/\r?\n/).some(n => n.toLowerCase() === name.toLowerCase());
  if (hasName(prefix + "/actions/variables", "variables", variable) ||
      hasName(prefix + "/actions/secrets", "secrets", secret)) {
    throw Error("Signing settings already exist. Refusing to replace them.");
  }
  if (!hasName(prefix + "/environments", "environments", environment)) {
    write("PUT", target, { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } });
    write("POST", target + "/deployment-branch-policies", { name: "main", type: "branch" });
  }
  if (get(target).deployment_branch_policy?.custom_branch_policies !== true) throw Error("Missing branch restriction");
  const policies = get(target + "/deployment-branch-policies");
  const policy = policies.branch_policies[0];
  if (policies.total_count !== 1 || policy.name !== "main" || policy.type !== "branch") throw Error("Expected main branch only");
  if (hasName(target + "/secrets", "secrets", secret)) throw Error("Signing key already exists. Refusing to replace it.");

  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const value = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  console.log("UI_PATCH_PUBLIC_KEY=" + value);
  run(["secret", "set", secret, "--repo", repo, "--env", environment],
    privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"));
  write("POST", prefix + "/actions/variables", { name: variable, value });
  if (get(prefix + "/actions/variables/" + variable).value !== value || !hasName(target + "/secrets", "secrets", secret)) {
    throw Error("Check the UI signing settings in GitHub Actions");
  }
  console.log("Verified public key and presence of the main-only signing secret.");
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv[2] !== "--configure") throw Error("Use --configure to initialize GitHub Actions signing");
  setup();
}
