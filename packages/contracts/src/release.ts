// The public repository ID survives a transfer. Never use a publisher name from a saved plugin.
export const RELEASE_REPOSITORY = 1516788360;
export const RELEASE_API = "https://api.github.com/repositories/" + RELEASE_REPOSITORY;

export function releasePage(metadata: unknown): string {
  if (metadata && typeof metadata === "object" && "id" in metadata && metadata.id === RELEASE_REPOSITORY
    && "full_name" in metadata && typeof metadata.full_name === "string" && /^[a-zA-Z0-9-]{1,39}\/manga$/.test(metadata.full_name)) {
    return "https://github.com/" + metadata.full_name + "/releases";
  }
  throw new Error("更新仓库标识不匹配");
}
