const existingProfiles = new Map([
  ["철산점", "CHULSAN"],
  ["목동점", "MOKDONG"],
  ["개봉점", "GAEBONG"],
  ["신정점", "SINJEONG"],
]);

export function getBranchProfiles() {
  const profiles = new Map(existingProfiles);
  for (const entry of (process.env.ERP_EXTRA_BRANCH_PROFILES ?? "").split(",")) {
    const [name, prefix] = entry.split("=").map((part) => part.trim());
    if (name && prefix && /^[A-Z][A-Z0-9_]*$/.test(prefix) && !profiles.has(name)
      && ![...profiles.values()].includes(prefix)) profiles.set(name, prefix);
  }
  return profiles;
}

export function getBranchSmsSender(branch: string) {
  const profile = getBranchProfiles().get(branch);
  return profile ? process.env[`SOLAPI_FROM_${profile}`] : undefined;
}
